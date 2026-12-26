import { describe, expect, it } from 'vitest';
import {
  clarificationForVagueConfirmation,
  extractSearchDirectives,
  isProfilePreferenceOnlyRequest,
} from './search-directives.js';

describe('search turn directives', () => {
  it.each([
    ['under ₹300', 300],
    ['budget is Rs. 1,200', 1200],
    ['use a budget of 700', 700],
  ])('extracts an explicit temporary budget from "%s"', (message, budget) => {
    expect(extractSearchDirectives(message).budgetRupees).toBe(budget);
  });

  it.each([
    'remove the budget filter',
    'no price limit',
    'show all options',
    'search broadly without any filters',
  ])('recognizes removal of a previous budget filter: "%s"', (message) => {
    expect(extractSearchDirectives(message).budgetRupees).toBeNull();
  });

  it('recognizes a changed cuisine and an explicit broadening request', () => {
    expect(extractSearchDirectives('Try Seafood instead').cuisine).toBe('Seafood');
    expect(extractSearchDirectives('Any cuisine is fine').cuisine).toBeNull();
  });

  it('separates temporary budgets from explicit saved-profile updates and delivery-city changes', () => {
    expect(extractSearchDirectives('under ₹300')).toMatchObject({ budgetRupees: 300 });
    expect(extractSearchDirectives('set my budget to ₹700').budgetRupees).toBe(700);
    expect(extractSearchDirectives('set my default budget to ₹700')).toMatchObject({
      profileBudgetRupees: 700,
    });
    expect(extractSearchDirectives('change my delivery city to Pune')).toMatchObject({
      profileCity: 'Pune',
    });
    expect(isProfilePreferenceOnlyRequest('set my default budget to ₹700')).toBe(true);
    expect(isProfilePreferenceOnlyRequest('find dinner under ₹700')).toBe(false);
  });

  it('treats a city request as temporary and recognizes a return to the delivery city', () => {
    expect(extractSearchDirectives('Show me options in Pune')).toMatchObject({
      searchCity: 'Pune',
    });
    expect(extractSearchDirectives('Back to my delivery city').searchCity).toBeNull();
    expect(isProfilePreferenceOnlyRequest('Show me options in Pune')).toBe(false);
  });

  it('clears stale cuisine and budget filters for an all-vegetarian no-budget request', () => {
    expect(
      extractSearchDirectives(
        'Find all vegetarian restaurants in Delhi without applying a budget filter.',
      ),
    ).toMatchObject({
      searchCity: 'Delhi',
      cuisine: null,
      budgetRupees: null,
    });
  });

  it.each(['yes', 'sure', 'go ahead'])('marks vague confirmation "%s"', (message) => {
    expect(extractSearchDirectives(message).vagueConfirmation).toBe(true);
  });

  it('asks for clarification when an affirmative reply follows an open question', () => {
    expect(
      clarificationForVagueConfirmation([
        { role: 'assistant', content: 'Would you like me to search for dinner?' },
      ]),
    ).toContain('What would you like me to go ahead with');
    expect(
      clarificationForVagueConfirmation([{ role: 'assistant', content: 'Here are options.' }]),
    ).toBeUndefined();
  });
});
