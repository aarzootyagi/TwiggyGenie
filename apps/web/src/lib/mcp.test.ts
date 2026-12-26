import { describe, expect, it, vi } from 'vitest';
import { callWithConstraints, type ToolName } from './mcp.js';

describe('MCP constraint adapter', () => {
  it('blocks an LLM-selected dish that does not satisfy retained spice constraints', async () => {
    const call = vi
      .fn<(name: ToolName, args: Record<string, unknown>) => Promise<Record<string, unknown>>>()
      .mockResolvedValueOnce({
        restaurants: [{ restaurant: { id: 'R001' } }],
      })
      .mockResolvedValueOnce({
        dishes: [{ id: 'D0002', spiceLevel: 1 }],
      });

    await expect(
      callWithConstraints(
        call,
        'add_to_cart',
        { dishId: 'D0001', quantity: 1 },
        { maxBudgetRupees: 300, maxEtaMinutes: 30, minSpiceLevel: 3 },
      ),
    ).rejects.toThrow('active search constraints');

    expect(call).toHaveBeenNthCalledWith(1, 'search_restaurants', {
      maxBudgetRupees: 300,
      maxEtaMinutes: 30,
      minSpiceLevel: 3,
      limit: 20,
    });
    expect(call).toHaveBeenNthCalledWith(2, 'get_menu', {
      restaurantId: 'R001',
      minSpiceLevel: 3,
      maxEtaMinutes: 30,
      maxDishPriceRupees: 300,
      limit: 50,
    });
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('tightens tool arguments to retained budget, ETA, and spice constraints', async () => {
    const call = vi.fn(async (_name: ToolName, args: Record<string, unknown>) => args);

    await callWithConstraints(
      call,
      'search_restaurants',
      { maxBudgetRupees: 500, maxEtaMinutes: 60, minSpiceLevel: 1 },
      { maxBudgetRupees: 300, maxEtaMinutes: 30, minSpiceLevel: 3 },
    );

    expect(call).toHaveBeenCalledWith('search_restaurants', {
      maxBudgetRupees: 300,
      maxEtaMinutes: 30,
      minSpiceLevel: 3,
    });
  });

  it('uses an explicitly changed temporary budget instead of the previous conversation budget', async () => {
    const call = vi.fn(async (_name: ToolName, args: Record<string, unknown>) => args);

    await callWithConstraints(
      call,
      'search_restaurants',
      { maxBudgetRupees: 700 },
      { maxBudgetRupees: 700 },
    );

    expect(call).toHaveBeenCalledWith('search_restaurants', { maxBudgetRupees: 700 });
  });

  it('does not reapply a cleared temporary budget when a broad search omits the filter', async () => {
    const call = vi.fn(async (_name: ToolName, args: Record<string, unknown>) => args);

    await callWithConstraints(call, 'search_restaurants', {}, {});

    expect(call).toHaveBeenCalledWith('search_restaurants', {});
  });

  it('retains a temporary city across follow-up searches without changing profile data', async () => {
    const call = vi.fn(async (_name: ToolName, args: Record<string, unknown>) => args);

    await callWithConstraints(call, 'search_restaurants', { cuisine: 'Seafood' }, { city: 'Pune' });

    expect(call).toHaveBeenCalledWith('search_restaurants', {
      cuisine: 'Seafood',
      city: 'Pune',
    });
  });

  it('preserves an explicit no-budget discovery request across search and menu calls', async () => {
    const call = vi.fn(async (_name: ToolName, args: Record<string, unknown>) => args);
    const constraints = { ignoreBudget: true };

    await callWithConstraints(call, 'search_restaurants', {}, constraints);
    await callWithConstraints(call, 'get_menu', { restaurantId: 'R001' }, constraints);

    expect(call).toHaveBeenNthCalledWith(1, 'search_restaurants', { ignoreBudget: true });
    expect(call).toHaveBeenNthCalledWith(2, 'get_menu', {
      restaurantId: 'R001',
      ignoreBudget: true,
    });
  });
});
