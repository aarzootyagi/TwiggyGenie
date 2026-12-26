import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export interface PendingPreview {
  previewId: string;
  confirmationId: string;
  expiresAt: number;
  highValueApproved: boolean;
}

export interface ActiveConstraints {
  maxBudgetRupees?: number;
  ignoreBudget?: boolean;
  maxEtaMinutes?: number;
  minSpiceLevel?: number;
  city?: string;
}

export interface ConversationState {
  pendingPreview?: PendingPreview;
  activeConstraints?: ActiveConstraints;
}

interface Envelope {
  encryptedState: true;
  iv: string;
  tag: string;
  ciphertext: string;
}

function key(): Buffer {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new Error('Conversation encryption is not configured.');
  return createHash('sha256').update(secret).digest();
}

export function sealConversationState(state: ConversationState): Envelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(state), 'utf8'), cipher.final()]);
  return {
    encryptedState: true,
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  };
}

export function openConversationState(value: unknown): ConversationState {
  if (typeof value !== 'object' || value === null) return {};
  const envelope = value as Partial<Envelope>;
  if (
    envelope.encryptedState !== true ||
    typeof envelope.iv !== 'string' ||
    typeof envelope.tag !== 'string' ||
    typeof envelope.ciphertext !== 'string'
  )
    return {};
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(envelope.iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
    const cleartext = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
    const parsed = JSON.parse(cleartext) as ConversationState;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}
