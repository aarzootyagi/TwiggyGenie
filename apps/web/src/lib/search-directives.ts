const cuisineNames = [
  'Biryani',
  'Chinese',
  'Desserts',
  'Healthy',
  'North Indian',
  'Seafood',
  'South Indian',
  'Street Food',
] as const;

export interface SearchDirectives {
  budgetRupees?: number | null;
  cuisine?: string | null;
  searchCity?: string | null;
  profileBudgetRupees?: number;
  profileCity?: string;
  vagueConfirmation: boolean;
}

export function extractSearchDirectives(message: string): SearchDirectives {
  const text = message.trim();
  const lower = text.toLowerCase();
  const directives: SearchDirectives = {
    vagueConfirmation: /^(?:yes|yeah|yep|sure|okay|ok|go ahead|please do)[.! ]*$/i.test(text),
  };

  const profileBudgetMatch = lower.match(
    /\b(?:set|change|update|save) my (?:default|saved|profile) budget to\s*(?:₹|rs\.?\s*)?([\d,]+)/i,
  );
  if (profileBudgetMatch?.[1]) {
    const budget = Number(profileBudgetMatch[1].replaceAll(',', ''));
    if (Number.isSafeInteger(budget) && budget > 0) directives.profileBudgetRupees = budget;
  }

  const cityMatch = lower.match(
    /\b(?:set|change|update|move) (?:my )?(?:delivery )?city to\s+(bengaluru|chennai|delhi|hyderabad|mumbai|pune)\b/i,
  );
  if (cityMatch?.[1]) {
    directives.profileCity = cityMatch[1].replace(/\b\w/g, (letter) => letter.toUpperCase());
  }
  if (directives.profileCity === undefined) {
    const requestedCity = lower.match(
      /\b(?:in|around|near|try|search(?:ing)? in|look(?:ing)? in)\s+(bengaluru|chennai|delhi|hyderabad|mumbai|pune)\b/i,
    );
    if (requestedCity?.[1]) {
      directives.searchCity = requestedCity[1].replace(/\b\w/g, (letter) => letter.toUpperCase());
    } else if (
      /\b(?:back to|use|search in) (?:my|the) (?:saved )?(?:delivery )?city\b|\bin my delivery city\b/i.test(
        text,
      )
    ) {
      directives.searchCity = null;
    }
  }

  const budgetMatch = lower.match(
    /\b(?:under|below|within|up to|maximum|max|budget(?: of| is)?|spend(?: up to)?|(?:set|change|make)(?: my)? budget to)\s*(?:₹|rs\.?\s*)?([\d,]+)/i,
  );
  if (directives.profileBudgetRupees !== undefined) {
    // Persistent profile changes are handled by the authenticated profile API,
    // never represented as a temporary search ceiling.
  } else if (budgetMatch?.[1]) {
    const budget = Number(budgetMatch[1].replaceAll(',', ''));
    if (Number.isSafeInteger(budget) && budget > 0) directives.budgetRupees = budget;
  } else if (
    /\b(?:remove|clear|drop|forget|ignore|without|no)\b.{0,32}\b(?:budget|price|spending|filters?)\b|\bno price limit\b|\bshow (?:me )?(?:everything|all options)\b|\b(?:broad search|search broadly|without (?:any )?filters|start (?:a )?fresh search)\b/i.test(
      text,
    )
  ) {
    directives.budgetRupees = null;
  }

  const cuisine = cuisineNames.find((name) => lower.includes(name.toLowerCase()));
  if (cuisine) {
    directives.cuisine = cuisine;
  } else if (
    /\b(?:any cuisine|all cuisines|no cuisine preference|broaden|broader|anything is fine|broad search|search broadly|without (?:any )?filters|start (?:a )?fresh search|all (?:the )?(?:vegetarian|veg) restaurants?)\b/i.test(
      text,
    )
  ) {
    directives.cuisine = null;
  }

  return directives;
}

export function isProfilePreferenceOnlyRequest(message: string): boolean {
  const text = message.trim();
  return (
    /^(?:please\s+)?(?:set|change|update|save) my (?:default|saved|profile) budget to\s*(?:₹|rs\.?\s*)?[\d,]+(?:\s*(?:rupees|rs\.?)?)?[.! ]*$/i.test(
      text,
    ) ||
    /^(?:please\s+)?(?:set|change|update|move) (?:my )?(?:delivery )?city to\s+(?:bengaluru|chennai|delhi|hyderabad|mumbai|pune)[.! ]*$/i.test(
      text,
    )
  );
}

export function clarificationForVagueConfirmation(history: { role: string; content: string }[]) {
  const lastAssistantMessage = [...history].reverse().find((item) => item.role === 'assistant');
  if (!lastAssistantMessage?.content.includes('?')) return undefined;
  return 'What would you like me to go ahead with—search for options, update your cart, or review the cart?';
}
