// A named demo adaptation is a launch brief even without the word “launch”.
// Keep the brand prefix, skill suggestion and canvas choice in agreement.
export const demoForBrand = /(?:^|[.!?]\s+|\n)(?:(?:please|can (?:you|we)|could (?:you|we)|i want (?:you )?to)\s+)?(?:recreate|remake|adapt)\s+(?:[^.!?\n]{1,80}?\s+)?demo\s+for\s+(?=\S)/i;

export const isLaunch = (message:string):boolean =>
  !/\b(?:one|single)\s+(?:(?:continuous|unbroken|uncut)\s+)?(?:shot|scene|take)\b/i.test(message) &&
  (/\b(?:launch(?!\s+(?:a|an|the)\b)|montage|trailer|brand reveal|logo reveal)\b/i.test(message) || demoForBrand.test(message.trim()));
