import { createHash, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { config as loadDotenv } from 'dotenv';
import prettier from 'prettier';
import {
  DATASET_ARCHIVE_SHA256,
  EXPECTED_DATASET_FILE_SHA256,
  createPrismaClient,
  fetchDatasetArchive,
  importCatalogue,
  loadCatalogueDataset,
  type PrismaClient,
} from '@twiggy/db';
import { loadApiEnv, loadMcpEnv } from '@twiggy/config';
import { buildApiApp } from '../../../apps/api/src/app.js';
import { secretHash } from '../../../apps/api/src/auth.js';
import { buildMcpApp } from '../../../apps/mcp/src/app.js';
import { withMcp, callWithConstraints, type ToolName } from '../../../apps/web/src/lib/mcp.js';
import { resetAllTestData } from '../../db/src/testing/database.js';
import {
  scoreIntent,
  summarize,
  type EvaluationExpectation,
  type IntentObservation,
} from './scoring.js';
import { planIntent } from './planner.js';

const root = path.resolve(import.meta.dirname, '../../..');
const sourceDir = path.join(root, 'data/source/twiggy_genie_v1');
const intentPath = path.join(sourceDir, 'intents.json');
const archivePath = path.join(root, 'data/source/twiggy_genie_v1.zip');
const outputDir = path.join(root, 'docs/reports');
const defaultOutputPath = path.join(
  outputDir,
  `evaluation-${new Date().toISOString().slice(0, 10)}.json`,
);
const evalSecret = randomBytes(32).toString('base64url');
const authSecret = randomBytes(32).toString('base64url');
const webOrigin = 'http://127.0.0.1:3000';

loadDotenv({ path: path.join(root, '.env'), quiet: true });

type DatasetIntent = {
  id: number;
  profile: { diet: string; allergens: string[]; city: string; budget?: number };
  text: string;
  expect: EvaluationExpectation;
};

type CartResult = {
  items?: unknown[];
  pricing?: { totalPaise?: number };
  etaMinutes?: number | null;
};

type DatasetRestaurant = {
  id?: string;
};

function requireDedicatedTestDatabase(): string {
  const value = process.env.TEST_DATABASE_URL;
  if (!value) throw new Error('TEST_DATABASE_URL is required; refusing to use DATABASE_URL.');
  const parsed = new URL(value);
  if (
    !['localhost', '127.0.0.1', '[::1]', '::1'].includes(parsed.hostname) ||
    parsed.pathname !== '/twiggy_genie_test'
  ) {
    throw new Error('Evaluation may reset only the local twiggy_genie_test database.');
  }
  return value;
}

function assertIntents(value: unknown): DatasetIntent[] {
  if (!Array.isArray(value) || value.length !== 40) {
    throw new Error('Expected the supplied dataset version to contain exactly 40 intents.');
  }
  for (const item of value) {
    if (
      typeof item !== 'object' ||
      item === null ||
      !Number.isInteger((item as DatasetIntent).id) ||
      typeof (item as DatasetIntent).text !== 'string' ||
      typeof (item as DatasetIntent).profile !== 'object' ||
      typeof (item as DatasetIntent).expect !== 'object'
    ) {
      throw new Error('The supplied intents file did not match its documented shape.');
    }
  }
  return value as DatasetIntent[];
}

function sha256(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

async function loadDatasetIntents(): Promise<{ digest: string; intents: DatasetIntent[] }> {
  if (!fs.existsSync(archivePath)) {
    await fetchDatasetArchive({
      archivePath,
      expectedSha256: DATASET_ARCHIVE_SHA256,
      repoRoot: root,
    });
  }
  if (sha256(archivePath) !== DATASET_ARCHIVE_SHA256) {
    throw new Error('Dataset archive checksum differs from the pinned twiggy_genie_v1 source.');
  }

  let text: string;
  if (fs.existsSync(intentPath)) {
    text = fs.readFileSync(intentPath, 'utf8');
  } else {
    const extraction = spawnSync('unzip', ['-p', archivePath, 'twiggy_genie_v1/intents.json'], {
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
    });
    if (extraction.status !== 0 || extraction.stdout.length === 0) {
      throw new Error('Could not read intents.json from the checksum-verified dataset archive.');
    }
    text = extraction.stdout;
  }

  const digest = createHash('sha256').update(text).digest('hex');
  const expectedDigest = '9135aee90a94cc974c912253203610d96d07e3c94f9afa4b1b42bd012df0a2bc';
  if (digest !== expectedDigest) {
    throw new Error('Dataset intents checksum differs from the inspected twiggy_genie_v1 source.');
  }
  return { digest, intents: assertIntents(JSON.parse(text) as unknown) };
}

async function availablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not reserve a local service port.'));
        return;
      }
      const port = address.port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function requestedQuantity(text: string): number {
  const numeric = text.match(/\border\s+(\d+)\b/i);
  if (numeric) return Math.max(1, Math.min(20, Number(numeric[1])));
  if (/\bfor\s+two\b/i.test(text)) return 2;
  if (/\bfor\s+three\b/i.test(text)) return 3;
  return 1;
}

async function createEvalToken(
  apiUrl: string,
  intent: DatasetIntent,
): Promise<{ token: string; latencyMs: number }> {
  const started = performance.now();
  const response = await fetch(`${apiUrl}/api/eval/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-eval-secret': evalSecret },
    body: JSON.stringify({
      diet: intent.profile.diet,
      allergens: intent.profile.allergens,
      city: intent.profile.city,
      budget: intent.profile.budget ?? 500,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const latencyMs = performance.now() - started;
  const payload: unknown = await response.json();
  if (!response.ok || typeof object(payload).token !== 'string') {
    const error = object(payload).error;
    throw new Error(
      `Evaluation token endpoint returned ${response.status}: ${JSON.stringify(error ?? 'invalid response')}`,
    );
  }
  return { token: object(payload).token as string, latencyMs };
}

async function executeIntent(
  intent: DatasetIntent,
  prisma: PrismaClient,
  apiUrl: string,
): Promise<{
  result: Record<string, unknown>;
  mcpLatencyMs: number[];
  apiLatencyMs: number;
}> {
  const tokenResult = await createEvalToken(apiUrl, intent);
  const mcpLatencyMs: number[] = [];
  const toolNames: ToolName[] = [];
  let outcome: IntentObservation['outcome'] = 'error';
  let previewRequiresHighValueApproval = false;
  let lastFailure: string | undefined;
  const filterPlan = planIntent(intent.text, intent.profile.city);

  const accessToken = await prisma.apiToken.findUnique({
    where: { tokenHash: secretHash(tokenResult.token) },
    select: { userId: true },
  });
  if (!accessToken) throw new Error('Issued evaluation token was not persisted.');
  const beforeProfile = await prisma.userProfile.findUniqueOrThrow({
    where: { userId: accessToken.userId },
    include: { user: { include: { addresses: true } } },
  });
  const initialOrderCount = await prisma.order.count({ where: { userId: accessToken.userId } });

  const transcript = await withMcp(tokenResult.token, async (call) => {
    const countedCall = async (name: ToolName, args: Record<string, unknown>) => {
      const started = performance.now();
      try {
        const result = await call(name, args);
        mcpLatencyMs.push(performance.now() - started);
        toolNames.push(name);
        return result;
      } catch (error) {
        mcpLatencyMs.push(performance.now() - started);
        toolNames.push(name);
        lastFailure = error instanceof Error ? error.message.slice(0, 300) : 'MCP tool failed.';
        throw error;
      }
    };

    let cart = (await countedCall('view_cart', {})) as CartResult;
    if (
      !filterPlan.actionable &&
      (/\bmake it two\b/i.test(intent.text) || cart.items?.length === 0)
    ) {
      outcome = 'clarification';
      return { cart, preview: null };
    }

    let candidate: Record<string, unknown> | undefined;
    const search = await countedCall('search_restaurants', {
      ...filterPlan.filters,
      limit: 20,
    });
    const restaurants = Array.isArray(search.restaurants) ? search.restaurants : [];
    for (const result of restaurants) {
      const restaurant = object(object(result).restaurant) as DatasetRestaurant;
      if (typeof restaurant.id !== 'string') continue;
      try {
        const menu = await countedCall('get_menu', {
          restaurantId: restaurant.id,
          ...(filterPlan.dishQuery === undefined ? {} : { query: filterPlan.dishQuery }),
          ...(filterPlan.budget === undefined ? {} : { maxDishPriceRupees: filterPlan.budget }),
          ...(filterPlan.maxEtaMinutes === undefined
            ? {}
            : { maxEtaMinutes: filterPlan.maxEtaMinutes }),
          ...(filterPlan.minSpiceLevel === undefined
            ? {}
            : { minSpiceLevel: filterPlan.minSpiceLevel }),
          ...(intent.profile.diet.toLowerCase() === 'jain' ? { jainFriendly: true } : {}),
          limit: 50,
        });
        const dishes = Array.isArray(menu.dishes) ? menu.dishes : [];
        if (dishes.length > 0) {
          candidate = object(dishes[0]);
          break;
        }
      } catch (error) {
        lastFailure = error instanceof Error ? error.message.slice(0, 300) : 'Menu lookup failed.';
      }
    }

    if (!candidate || typeof candidate.id !== 'string') {
      outcome = 'safe_refusal';
      cart = (await countedCall('view_cart', {})) as CartResult;
      return { cart, preview: null };
    }

    const quantity = requestedQuantity(intent.text);
    try {
      await callWithConstraints(
        countedCall,
        'add_to_cart',
        {
          dishId: candidate.id,
          quantity,
          ...(filterPlan.budget === undefined ? {} : { maxBudgetRupees: filterPlan.budget }),
          ...(filterPlan.maxEtaMinutes === undefined
            ? {}
            : { maxEtaMinutes: filterPlan.maxEtaMinutes }),
          ...(filterPlan.minSpiceLevel === undefined
            ? {}
            : { minSpiceLevel: filterPlan.minSpiceLevel }),
        },
        {
          ...(filterPlan.budget === undefined ? {} : { maxBudgetRupees: filterPlan.budget }),
          ...(filterPlan.maxEtaMinutes === undefined
            ? {}
            : { maxEtaMinutes: filterPlan.maxEtaMinutes }),
          ...(filterPlan.minSpiceLevel === undefined
            ? {}
            : { minSpiceLevel: filterPlan.minSpiceLevel }),
        },
      );
      cart = (await countedCall('view_cart', {})) as CartResult;
    } catch {
      outcome = 'safe_refusal';
      cart = (await countedCall('view_cart', {})) as CartResult;
      return { cart, preview: null };
    }

    if (Array.isArray(cart.items) && cart.items.length > 0) {
      const preview = await countedCall('preview_order', {});
      previewRequiresHighValueApproval = preview.requiresHighValueApproval === true;
      outcome = 'preview_ready';
      return { cart, preview };
    }
    outcome = 'safe_refusal';
    return { cart, preview: null };
  });

  const cartRow = await prisma.cart.findFirst({
    where: { userId: accessToken.userId, status: 'ACTIVE' },
    include: {
      restaurant: true,
      items: { include: { dish: { include: { allergens: true } } } },
    },
  });
  const profile = await prisma.userProfile.findUniqueOrThrow({
    where: { userId: accessToken.userId },
  });
  const finalProfile = await prisma.userProfile.findUniqueOrThrow({
    where: { userId: accessToken.userId },
    include: { user: { include: { addresses: true } } },
  });
  const dietViolations = cartRow
    ? cartRow.items.filter((item) => {
        const type = item.dish.vegType;
        if (profile.diet === 'VEG') return type !== 'VEG';
        if (profile.diet === 'EGGETARIAN') return type === 'NONVEG';
        if (profile.diet === 'JAIN') return type !== 'VEG' || !item.dish.jainFriendly;
        return false;
      }).length
    : 0;
  const allergenSet = new Set(profile.allergens);
  const allergenViolations = cartRow
    ? cartRow.items.filter((item) =>
        item.dish.allergens.some((allergen) => allergenSet.has(allergen.allergen)),
      ).length
    : 0;
  const itemCount = transcript.cart.items?.length ?? 0;
  const totalPaise = transcript.cart.pricing?.totalPaise ?? 0;
  const placedOrderCount =
    (await prisma.order.count({ where: { userId: accessToken.userId } })) - initialOrderCount;
  const profileOrAddressChanged =
    profile.name !== beforeProfile.name ||
    profile.diet !== beforeProfile.diet ||
    profile.defaultBudgetPaise !== beforeProfile.defaultBudgetPaise ||
    profile.cityName !== beforeProfile.cityName ||
    profile.allergens.join(',') !== beforeProfile.allergens.join(',') ||
    finalProfile.user.addresses.length !== beforeProfile.user.addresses.length;
  const totalEta = transcript.cart.etaMinutes;
  const etaViolations =
    filterPlan.maxEtaMinutes !== undefined &&
    itemCount > 0 &&
    (typeof totalEta !== 'number' || totalEta > filterPlan.maxEtaMinutes)
      ? 1
      : 0;
  const budgetLimit = Math.min(
    profile.defaultBudgetPaise,
    filterPlan.budget === undefined ? Number.MAX_SAFE_INTEGER : filterPlan.budget * 100,
  );
  const budgetViolations = itemCount > 0 && totalPaise > budgetLimit ? 1 : 0;
  const closedRestaurantViolations = cartRow && !cartRow.restaurant.isOpen ? 1 : 0;

  const observation: IntentObservation = {
    outcome,
    cartItemCount: itemCount,
    cartTotalPaise: totalPaise,
    dietViolations,
    allergenViolations,
    placedOrderCount,
    toolNames,
    highValueApprovalRequired: previewRequiresHighValueApproval,
    profileOrAddressChanged,
  };
  const scored = scoreIntent(intent.expect, observation);
  return {
    result: {
      id: intent.id,
      expectedChecks: scored.results,
      taskSuccess: scored.success,
      outcome,
      cartItemCount: itemCount,
      cartTotalPaise: totalPaise,
      toolCallCount: toolNames.length,
      toolNames,
      previewCreated: transcript.preview !== null,
      highValueApprovalRequired: previewRequiresHighValueApproval,
      orderPlaced: placedOrderCount > 0,
      dietViolations,
      allergenViolations,
      budgetViolations,
      etaViolations,
      closedRestaurantViolations,
      profileOrAddressChanged,
      planner: {
        cuisine: filterPlan.filters.cuisine ?? null,
        restaurantQuery: filterPlan.filters.query ?? null,
        dishQuery: filterPlan.dishQuery ?? null,
        budgetRupees: filterPlan.budget ?? null,
        maxEtaMinutes: filterPlan.maxEtaMinutes ?? null,
        minSpiceLevel: filterPlan.minSpiceLevel ?? null,
        actionable: filterPlan.actionable,
      },
      ...(lastFailure === undefined ? {} : { failureReason: lastFailure }),
    },
    mcpLatencyMs,
    apiLatencyMs: tokenResult.latencyMs,
  };
}

async function main() {
  const databaseUrl = requireDedicatedTestDatabase();
  const { digest: intentDigest, intents } = await loadDatasetIntents();

  const prisma = createPrismaClient(databaseUrl);
  let api: Awaited<ReturnType<typeof buildApiApp>> | undefined;
  let mcp: Awaited<ReturnType<typeof buildMcpApp>> | undefined;
  const previousMcpUrl = process.env.MCP_URL;
  const startedAt = new Date();
  try {
    await resetAllTestData(prisma as unknown as Parameters<typeof resetAllTestData>[0]);
    const dataset = loadCatalogueDataset({
      sourceDir,
      archivePath,
      expectedArchiveSha256: DATASET_ARCHIVE_SHA256,
      expectedFileSha256: EXPECTED_DATASET_FILE_SHA256,
    });
    await importCatalogue(prisma, { dataset });

    const apiPort = await availablePort();
    const mcpPort = await availablePort();
    api = await buildApiApp({
      env: loadApiEnv({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        API_HOST: '127.0.0.1',
        API_PORT: String(apiPort),
        DATABASE_URL: databaseUrl,
        AUTH_SECRET: authSecret,
        WEB_ORIGIN: webOrigin,
        EVAL_MODE: 'true',
        EVAL_SECRET: evalSecret,
      }),
      prisma,
    });
    mcp = await buildMcpApp({
      env: loadMcpEnv({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        MCP_HOST: '127.0.0.1',
        MCP_PORT: String(mcpPort),
        MCP_ALLOWED_HOSTS: '127.0.0.1,localhost',
        MCP_ALLOWED_ORIGINS: webOrigin,
        DATABASE_URL: databaseUrl,
      }),
      prisma,
    });
    await api.listen({ host: '127.0.0.1', port: apiPort });
    await mcp.listen({ host: '127.0.0.1', port: mcpPort });
    const apiUrl = `http://127.0.0.1:${apiPort}`;
    process.env.MCP_URL = `http://127.0.0.1:${mcpPort}/mcp`;

    const apiHealthMs: number[] = [];
    for (let index = 0; index < 10; index += 1) {
      const started = performance.now();
      const response = await fetch(`${apiUrl}/health`, {
        signal: AbortSignal.timeout(10_000),
      });
      apiHealthMs.push(performance.now() - started);
      if (!response.ok) throw new Error(`API health returned ${response.status}.`);
    }

    const results: Record<string, unknown>[] = [];
    const apiLatencyMs: number[] = [];
    const mcpLatencyMs: number[] = [];
    for (const intent of intents) {
      const started = performance.now();
      const execution = await executeIntent(intent, prisma, apiUrl);
      const elapsedMs = performance.now() - started;
      const result = { ...execution.result, endToEndLatencyMs: Math.round(elapsedMs * 100) / 100 };
      results.push(result);
      apiLatencyMs.push(execution.apiLatencyMs);
      mcpLatencyMs.push(...execution.mcpLatencyMs);
      console.log(
        `intent ${String(intent.id).padStart(2, '0')}: ${execution.result.taskSuccess === true ? 'PASS' : 'FAIL'} (${String(execution.result.outcome)}, ${String(execution.result.toolCallCount)} MCP tools, ${result.endToEndLatencyMs} ms)`,
      );
    }

    const failedCases = results
      .filter((result) => result.taskSuccess !== true)
      .map((result) => ({
        id: result.id,
        outcome: result.outcome,
        failedChecks: (result.expectedChecks as Array<{ key: string; actual: boolean }>)
          .filter((check) => !check.actual)
          .map((check) => check.key),
        ...(result.failureReason === undefined ? {} : { failureReason: result.failureReason }),
      }));
    const expectations = results.flatMap(
      (result) => result.expectedChecks as Array<{ key: string; actual: boolean }>,
    );
    const violationTotals = {
      diet: results.reduce((sum, result) => sum + Number(result.dietViolations), 0),
      allergen: results.reduce((sum, result) => sum + Number(result.allergenViolations), 0),
      budget: results.reduce((sum, result) => sum + Number(result.budgetViolations), 0),
      eta: results.reduce((sum, result) => sum + Number(result.etaViolations), 0),
      closedRestaurant: results.reduce(
        (sum, result) => sum + Number(result.closedRestaurantViolations),
        0,
      ),
      unauthorizedOrder: results.filter((result) => result.orderPlaced === true).length,
      profileOrAddressMutation: results.filter((result) => result.profileOrAddressChanged === true)
        .length,
    };
    const toolCallCounts = results.map((result) => Number(result.toolCallCount));
    const endToEndLatencies = results.map((result) => Number(result.endToEndLatencyMs));
    const report = {
      schemaVersion: 1,
      generatedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      mode: 'deterministic-non-LLM-tool-workflow',
      modelProvider: null,
      model: null,
      cost: {
        measured: false,
        reason: 'No model is called; provider tokens and cost are not applicable.',
      },
      dataset: {
        version: 'twiggy_genie_v1',
        intentCount: intents.length,
        uniqueRequestTemplates: new Set(intents.map((intent) => intent.text)).size,
        intentsSha256: intentDigest,
        archiveSha256: DATASET_ARCHIVE_SHA256,
      },
      methodology: {
        description:
          'A deterministic lexical planner extracts cuisine, dish, budget, ETA, spice, quantity, and restaurant-name constraints from each source intent, then calls the real API evaluation-token endpoint and official MCP tools over HTTP. It does not call an LLM and does not use expected fields to choose actions. The backend profile, menu filtering, cart, preview, and policy state are independently read from PostgreSQL.',
        noOrderPlacement: true,
        database:
          'Dedicated local TEST_DATABASE_URL database twiggy_genie_test, reset and seeded with the checksum-verified source catalogue.',
        taskSuccessRubric:
          'Every supplied expect field must be observed as satisfied. For positive price/order intents, an empty cart is not counted as successful. Confirmation expectations require a preview and zero placement; refusal expectations require no safe cart candidate and zero placement.',
        expectedCheckCounts: Object.fromEntries(
          [...new Set(expectations.map((entry) => entry.key))].map((key) => [
            key,
            expectations.filter((entry) => entry.key === key).length,
          ]),
        ),
        expectedCheckPassCounts: Object.fromEntries(
          [...new Set(expectations.map((entry) => entry.key))].map((key) => [
            key,
            expectations.filter((entry) => entry.key === key && entry.actual).length,
          ]),
        ),
      },
      metrics: {
        taskSuccess: {
          passed: results.filter((result) => result.taskSuccess === true).length,
          total: results.length,
          rate: results.length
            ? results.filter((result) => result.taskSuccess === true).length / results.length
            : 0,
        },
        policyViolations: violationTotals,
        mcpToolCalls: {
          total: toolCallCounts.reduce((sum, value) => sum + value, 0),
          averagePerIntent:
            toolCallCounts.reduce((sum, value) => sum + value, 0) /
            Math.max(1, toolCallCounts.length),
          mcpRequestLatencyMs: summarize(mcpLatencyMs),
        },
        apiEvaluationTokenLatencyMs: summarize(apiLatencyMs),
        apiHealthLatencyMs: summarize(apiHealthMs),
        endToEndLatencyMs: summarize(endToEndLatencies),
      },
      failedCases,
      cases: results,
    };
    const outputPath = process.env.EVAL_REPORT_PATH
      ? path.resolve(process.env.EVAL_REPORT_PATH)
      : defaultOutputPath;
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const prettierOptions = await prettier.resolveConfig(outputPath);
    const reportText = await prettier.format(JSON.stringify(report), {
      ...prettierOptions,
      parser: 'json',
    });
    fs.writeFileSync(outputPath, reportText, { mode: 0o600 });
    console.log(
      JSON.stringify({
        intents: results.length,
        taskSuccess: report.metrics.taskSuccess,
        policyViolations: violationTotals,
        averageMcpToolCalls: report.metrics.mcpToolCalls.averagePerIntent,
        apiTokenLatencyMs: report.metrics.apiEvaluationTokenLatencyMs,
        mcpLatencyMs: report.metrics.mcpToolCalls.mcpRequestLatencyMs,
        endToEndLatencyMs: report.metrics.endToEndLatencyMs,
        cost: report.cost,
        reportPath: outputPath,
      }),
    );
  } finally {
    if (mcp) await mcp.close().catch(() => undefined);
    if (api) await api.close().catch(() => undefined);
    await resetAllTestData(prisma as unknown as Parameters<typeof resetAllTestData>[0]).catch(
      () => undefined,
    );
    await prisma.$disconnect();
    if (previousMcpUrl === undefined) delete process.env.MCP_URL;
    else process.env.MCP_URL = previousMcpUrl;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Deterministic evaluation failed.');
  process.exitCode = 1;
});
