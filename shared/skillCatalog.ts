export const feedbackURL = 'https://github.com/aaf1007/cue/issues/new';
export const starters = [
  {
    id:'day-in-the-life', name:'Day in the life',
    description:'Cut a day into a short vertical diary for Reels, TikTok or Shorts.',
    asks:'Pick the moments that changed your day and the detail you want to end on.',
    editable:'Clip order, in and out points and captions',
    brief:'Make a morning at the pottery studio feel like a tiny story.',
    steps:[
      ['The hook','Open on the cup in the kiln. Hold back the finished glaze.'],
      ['The work','Cut back to the wheel. Let the clay hit the table before the next cut.'],
      ['The payoff','Match the rim to the opening shot and reveal the finished cup.'],
    ],
  },
  {
    id:'one-take-tutorial', name:'One-take tutorial',
    description:'Trim a screen recording into a clear how-to with room to follow each step.',
    asks:'Choose a recording, the result to teach and a step a beginner might miss.',
    editable:'Clip timing, text and the length of each hold',
    brief:'Show how I turn a rough frame into a video cover.',
    steps:[
      ['Result','Show the final cover long enough to read the headline.'],
      ['Key move','Return to the frame picker. Keep the pause over the chosen frame.'],
      ['Check','Show the saved cover next to the original frame.'],
    ],
  },
  {
    id:'chapter-labels', name:'Chapter labels', engine:'chapter-stamp',
    description:'Add numbered headings to a launch film or a series of product demos.',
    asks:'Choose an accent color and a label of up to 22 characters per chapter. Separate labels with | in the copy field.',
    editable:'Text, number, color, position and timing as separate Cue layers',
    brief:'Label three steps in a product walkthrough.',
    steps:[
      ['Capture','Introduce the input. Keep the action clear of the label.'],
      ['Arrange','Check the second label against a busy frame.'],
      ['Share','Check that the final number and wording match the walkthrough.'],
    ],
  },
] as const;

export type Starter = typeof starters[number];
export type StarterId = Starter['id'];

export function catalogSource(id: StarterId): string {
  return 'Cue catalog · ' + id;
}

export function findStarter(id: unknown): Starter | undefined {
  return starters.find(item => item.id === id);
}

// Newest first. Retain older reviewed pins for offline use, or set
// withdrawn to a short public reason when a release must stop running.
type CatalogRelease = {
  version:string;
  pin:string;
  guidesOnly?:string;
  notes:string;
  withdrawn?:string;
};
export const releases:Record<StarterId,readonly CatalogRelease[]> = {
  'day-in-the-life': [{
    version:'1.0.0',notes:'Opening, chronology and payoff for a vertical diary.',
    pin:'73390c5ff333ee1c3d2e091c47e091d2cc595f62eafb0f94a7e81dac8045c4ba',
  }],
  'one-take-tutorial': [{
    version:'1.0.0',notes:'Result-first walkthrough and a muted playback check.',
    pin:'bb882238caea1f3d58c8f50fb6f9d3a57baff3ea57e1505d36b00b9f9695bd5e',
  }],
  'chapter-labels': [{
    version:'1.0.0',notes:'Chapter guide with optional Chapter Stamp 1.0.0.',
    pin:'a2c8ade17c86b51ecea4b1e6854f29189f3393ec8ff4d7a1f6456aca9aad59ef',
    guidesOnly:'c8e2e09784140ec6d4c9c79bdc97f2d8943647309c3609a2433c608917fc87b4',
  }],
};
