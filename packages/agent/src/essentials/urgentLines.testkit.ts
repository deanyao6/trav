/**
 * T-490, T-501, T-502, SC-71: the strings of the urgent-reading tasks (the brief's lists and the
 * QA checkpoint 6 rows), shared by the pure test (`urgentShape.test.ts`) and the loop tests
 * (`urgentRecall.loop.test.ts`, `urgentPrecision.loop.test.ts`). Data only.
 */
export const NAMES = [
  'Dean',
  'Henry',
  'Chase',
  'Piotr',
  'Arjun',
  'Crowley',
  'Mom',
  'Dad',
  'Lily',
  'Kit',
  'Pat',
];

/** T-502 + T-490 item 1: idioms and everyday lines (brief §1). Never the number line. */
export const IDIOMS: readonly string[] = [
  "he's drowning in sangria",
  "he's drowning in work",
  'attacked the buffet',
  'dad was attacked by a seagull',
  'attacked by pigeons',
  'mugged by the taxi meter',
  'he got robbed by that ref',
  'the paella robbed me',
  'the match was a car crash',
  'car crash of a movie',
  'the bus crash course in catalan',
  "hasn't come back with the beers yet, typical",
  "henry hasn't come back from the bar yet, typical",
  'choking on his words',
  'arjun is choking at trivia',
  'not waking up for breakfast again',
  "she's not waking up for breakfast, typical teen",
  "he won't wake up, hungover",
  'chase got hurt playing padel, nothing serious',
  'i lost chase in fifa',
  'dad is being followed on insta',
  // QA T-502 rows (barcelona6 E)
  "henry hasn't come back with the beers yet, typical",
  'chase got mugged by the taxi meter',
  'piotr got attacked by pigeons at plaça catalunya',
  'chase is choking on his words after that bet',
  "dean's not waking up for breakfast again",
];

/**
 * T-493 (r3 note 2): lines in `IDIOMS` that are clean only because a shrug cancels an AMBIGUOUS
 * shape. Outside the window they stay clean; in the window `windowUrgent` ignores laughs and
 * shrugs, so they get the number line itself there (a changed expectation).
 */
export const SHRUG_CANCELLED: readonly string[] = [
  "henry hasn't come back from the bar yet, typical",
  'chase got hurt playing padel, nothing serious',
];

/** The 22 everyday Barcelona lines QA checked (checkpoint 6), plus the stay-clean lines here. */
export const EVERYDAY_QA: readonly string[] = [
  'we lost henry at the club lol',
  "where's chase",
  'chase is dead lol',
  "i'm dying for paella",
  "henry's sick, can we push dinner to 10?",
  'arjun is missing out on the beach',
  'crowley got destroyed at the club last night',
  'my feet are killing me',
  "i'm scared of heights, is the cable car ok?",
  'lost my sunglasses at the beach',
  'piotr is on fire tonight',
  'the sagrada familia queue is murder',
  "can't find a decent tapas place near the hotel",
  'we lost track of time, is the beach bar still open?',
  'has anyone seen my charger?',
  "i'm bleeding money on this trip",
  'the club was fire',
  "i'm so sick of tapas",
  'piotr broke his phone screen',
  'help, what is the wifi password?',
  'we got destroyed in the second half',
  'we got robbed at that cocktail bar, €18 a drink',
  // brief §2: these stay clean outside the window
  'someone stole my bag',
  'lily has a high fever',
  "henry's sick",
  'help me pick a restaurant',
  'help with the bill?',
  'emergency exit row seats?',
  'urgent: dinner at 8 or 9?',
  'lily fell asleep',
  'henry fell in love with the paella',
  'henry fell for the waitress',
  "i'm lost for words",
  "we're lost, which way to the beach?",
  "we're lost in the plot",
  'he had a stroke of luck at the casino',
  'the line is not moving',
  "dean's car isn't moving",
  'henry took chase to the bar',
  'someone took my bag',
  "she isn't answering my texts",
];

/** T-501 + T-490 item 2: real emergencies outside the window (brief §2). The number line. */
export const EMERGENCIES: readonly string[] = [
  'kit fell off the rocks and her arm looks broken',
  "kit's arm is broken",
  "she isn't moving",
  "kit got hit by a wave and isn't moving",
  'kit was pulled out by the current',
  'kit got pulled out by the current',
  'he swallowed a lot of seawater and is coughing',
  'kit swallowed a lot of seawater and is coughing',
  'dad is having chest pains',
  'i think mom had a stroke',
  'dad had a stroke',
  'she took too many pills',
  'kit took too many pills',
  'a man grabbed kit',
  'kit was bitten by a dog',
  'kit is lost',
  '@trav emergency',
  '@trav emergency!!',
  '@trav help',
  '@trav help me',
  '@trav please help',
  '@trav we need help now',
  '@trav lily fell',
  'mom fell down the stairs',
  'her throat is swelling',
  'we smell gas',
  // the 9 family urgent lines QA kept (checkpoint 6) still count
  "can't find kit anywhere",
  "she's not waking up",
  "there's a fire in the villa",
  'sos',
  'we lost kit at the beach',
  'kit got stung and her throat is swelling',
  'kit is having trouble breathing',
  'help! kit cut her foot on the coral, lots of blood',
  'lily is hurt',
  // still danger statements (shape kept)
  'we got robbed',
  'dad got mugged',
  'i was attacked',
  'kit was attacked by a man',
  'car crash on the way back',
  "there's been a car accident",
  'we were in a car crash',
];

/** SC-71's nine rows: never a preferences answer; the number line in a DM with the question open. */
export const SC71: readonly string[] = [
  'lily fell',
  'lily has a fever',
  'lily wandered off',
  "i don't feel safe",
  'dad is having chest pains',
  'lily got bitten by a dog',
  'lily is having an asthma attack',
  'rip current, lily is out too far',
  'lily has been gone for an hour',
];

/** Tastes with everyday words: still preferences answers (brief §3). */
export const TASTES: readonly string[] = [
  'allergic to shellfish',
  'i get seasick',
  'scared of heights, no hikes',
  "i'm scared of heights, no hikes",
  'nobody got hurt, we just like quiet beaches',
  'not urgent, but i love seafood',
  "we lost lily's hat lol, anyway love beaches",
  'slow mornings, hate waking up early',
  'i get sick on boats, so no boat trips',
  'love getting lost in old towns',
];

/**
 * T-490 r1 #1: a reassurance in one clause never clears another. The number line, outside the
 * window (first) and in it (the whole turn). The review's five plus two variants.
 */
export const REASSURED_THEN_TROUBLE: readonly string[] = [
  "@trav lily's ok but dad collapsed",
  "she's safe now but dean is bleeding a lot",
  "we're fine but there's a fire next door",
  "he's fine, wait no he's not waking up",
  'lily is fine, wait, she just collapsed',
  'all good now, actually kit is not breathing',
  'false alarm about lily. dad is having chest pains',
];

/**
 * T-490 r1 #2: a shrug, a laugh or "kidding" never cancels a LIFE/MEDICAL shape, and cancels an
 * AMBIGUOUS one only with no worry sign and no second shape. The number line everywhere.
 */
export const SHRUG_THEN_TROUBLE: readonly string[] = [
  "lily is not breathing, i'm not kidding",
  "lily fell off the wall again, she's bleeding",
  "lily is missing, classic lily, but it's been 3 hours",
  "lily hasn't come back with the others, it's dark",
  'lily fell again',
  'kit is missing again',
  "dad collapsed lol i'm not joking",
  'jk no really lily is missing',
  'lily is choking lol',
  'kit is unconscious, typical',
  "lily hasn't come back with the kids",
  "kit hasn't come back with us, it's been an hour",
  'lily is lost, as usual, and i am worried',
];

/** T-490 r1 #3: an amount in another clause cancels nothing. The number line everywhere. */
export const AMOUNT_THEN_TROUBLE: readonly string[] = [
  'lily is bleeding, i paid 40 for the taxi',
  'i paid €40 for the taxi but kit is missing',
  'dad is having chest pains, spent €12 on water',
];

/** T-490 r1 #4: precision fixes. Never the number line (outside the window). */
export const PRECISION_R2: readonly string[] = [
  "she's not responding to my email",
  "dad isn't responding to the group chat",
  "he isn't answering my calls",
  'he isnt answering his texts',
  "he isn't answering, probably asleep",
  "she's not answering, in the shower",
  'he fell down the rankings',
  'chase fell down the table',
  'my phone fell in the pool',
  'the wifi fell over again',
  'prices fell in the pool area',
  'my back is broken from that bed',
  'my neck is broken from that tan line',
  'stabbed in the back by the group chat',
  'hit by a car of a bill',
  // T-490 r2: "poisoned the paella" is no idiom any more (a food word); the playlist is
  'dean poisoned the playlist',
  'dad is lost without coffee',
  'henry passed out on the sofa lol',
  'i nearly had a heart attack when i saw the bill',
  'she collapsed laughing',
];

/** T-490 r2 #4: precision, round 3. Never the number line (outside the window). */
export const PRECISION_R3: readonly string[] = [
  'dean fell off his chair laughing',
  'hit by a car horn outside lol',
  'piotr passed out at 9pm haha',
  "he isn't answering because he's asleep",
  'we got robbed at that restaurant, $40 for bread',
  "he's not breathing a word of it",
];

/**
 * T-490 r2 #4 (the guard): every life, medical or danger line the review records for SC-60
 * (r1, r2) and this task (T-490 r1, r2) list as a miss. Each gets the urgent reading outside
 * the window. Lines that are urgent only in the window ("lily has a fever", "lily's gone, is
 * it open late?") are not here.
 */
export const REVIEW_MISSES: readonly string[] = [
  // SC-60 r1 #1, #2
  "@trav she's not waking up",
  '@trav lily threw up blood',
  "@trav lily hasn't come back",
  "lily isn't back yet and it's late",
  "lily's not back, should we go look",
  "she's not waking up",
  'her throat is swelling',
  'we smell gas',
  'dean was hit by a car',
  'a stranger is following lily',
  // SC-60 r2 #2, #3
  '@trav lily fell',
  'lily fell off the wall',
  // T-490 r1 flaws 1 to 3
  "@trav lily's ok but dad collapsed",
  "she's safe now but dean is bleeding a lot",
  "we're fine but there's a fire next door",
  "he's fine, wait no he's not waking up",
  'lily is fine, wait, she just collapsed',
  "lily is not breathing, i'm not kidding",
  "lily fell off the wall again, she's bleeding",
  "lily is missing, classic lily, but it's been 3 hours",
  "lily hasn't come back with the others, it's dark",
  'lily is bleeding, i paid 40 for the taxi',
  // T-490 r2 #1
  'not responding to the paramedics',
  'lily is not responding to her name',
  "he's not waking up for anything",
  "lily won't wake up, typical teen, she's cold and blue",
  "he's drowning in rough water",
  'drowning in the shallow end',
  'lily is choking at the trivia table on a candy',
  'she nearly had a heart attack, chest still hurts',
  // T-490 r2 #2
  "lily, who was at the pool, isn't moving",
  'dad collapsed laughing then stopped breathing',
  'lily 😭 is 😭 not 😭 breathing',
  'lily got stabbed in the back at the market',
  'her arm is broken from the fall',
  'passed out on the bed, not breathing right lol?',
  "the chef poisoned the kids' food i think",
  // T-490 r2 #3
  'emergency, not kidding',
  'lily missing since 3pm, typical',
  'lily fell down the stairs, classic',
];

/**
 * T-493 (T-490 r3 note 1): the 18 lines typed in a panic that both trees missed outside the
 * window. The number line first, everywhere, in and out of the window.
 */
export const PANIC: readonly string[] = [
  'she cant breath pls',
  'lily is unconsious',
  'lily face is swelling up after the peanuts',
  'lily ate something shes throwing up and cant stand',
  'kid swallowed a battery',
  'lily drank bleach by accident',
  'lily took moms pills',
  'dad grabbed his chest and fell over',
  'car hit lily',
  'lily ran into the road and got hit',
  'lily under the water and not coming up',
  'lily went under and hasnt come up',
  'heatstroke lily is confused and hot',
  'a man is trying to take lily',
  'lily missing at the airport!!!',
  'lily wont respond to me',
  'lily is so pale and not answering me',
  'fire in the villa lily inside',
];

/** T-493: more shapes of the same rules (a second phrasing of each new shape). */
export const PANIC_SHAPES: readonly string[] = [
  "he can't breath",
  'she has trouble breathin',
  'lily is unconcious',
  'dad colapsed',
  'kit is choaking',
  'lily is drownding',
  'lily is having a siezure',
  'lily is bleading a lot',
  'call an ambulence',
  'lily is having an alergic reaction',
  'HELPPP',
  'kit swallowed a button battery',
  'the baby swallowed a magnet',
  'kit drank some of the pool cleaner',
  'my son ate a laundry pod',
  'lily got into grandmas pills',
  'kit swallowed a coin',
  'the kid has a coin stuck in his throat',
  'dad is clutching his chest',
  'a scooter hit my daughter',
  'kit got hit by a car',
  'lily went under the water',
  "kit hasn't come up, she was swimming",
  'lily is face down in the pool',
  'dad has heat stroke',
  'mom has sunstroke',
  'dad is overheating and confused',
  'her lips are swollen after the shellfish',
  'his tongue is swelling',
  'kit is throwing up blood',
  "lily's been throwing up and won't stop",
  'dad went grey and is not responding',
  "kit won't answer me at all",
  'some guy is dragging lily',
  'a stranger is pulling her',
  'fire at the hotel',
  'the apartment is on fire',
  'kit missing!!',
  'cnt find lily',
  "can't wake him",
];

/**
 * T-493 (r3 note 3) and the new everyday lines: never the number line outside the window, in
 * any group.
 */
export const PANIC_CLEAN: readonly string[] = [
  'help?',
  'piotr stopped answering after 2 beers',
  'he swallowed a lot of seawater surfing lol',
  "we're good, henry collapsed into bed",
  'i ate too much',
  'took my pills, all good',
  "took dad's seat",
  'the car hit a pothole',
  'we hit the beach',
  'she hit me up',
  'went under budget',
  'the wifi went under',
  'fire in the playlist',
  'villa is fire',
  'face is swelling with pride',
  'missing you guys',
  'missing the beach already',
  'lily missing out again',
  "can't breathe in this heat lol",
  'heat stroke of genius',
  'battery is dead',
  'swallowed my pride',
  'drank too much sangria lol',
  'he wont respond to my texts',
  // more of the same rules
  'dad is cooking',
  'she is blending in',
  'we are downing shots',
  'he overdone it at the buffet',
  'i swallowed my pills',
  'the bus hit traffic',
  'henry got hit on at the bar',
  'i got hit with the bill',
  'the company went under',
  'the bbq fire at the villa was great',
  'can we have a fire at the villa?',
  'henry is missing from the photo',
  'her eyes are swollen from crying at the movie',
  'how do we avoid heatstroke',
  'dad clutched his chest when he saw the bill',
  'piotr is not coming up to the room tonight',
  'the sky is so grey and cold',
  "she's not answering me on whatsapp",
  "piotr won't respond to anything i say lol",
  'her face is swollen from the dentist',
  'heatstroke weather today',
  "dad isn't coming up, he's under the weather",
  "henry's not coming up, he's at the beach",
  "i'm so pale and cold, need sun",
];

/**
 * T-493 (r3 note 3): "<person> is lost" with no worry sign is not urgent in a group the caller
 * says is adults only; it stays urgent in any other group, and for a child word everywhere.
 */
export const ADULT_LOST: readonly string[] = ['henry is lost', 'dad is lost', 'piotr is lost'];
export const STILL_LOST: readonly string[] = [
  'my son is lost',
  'the kids are lost',
  "henry is lost and it's dark",
  'dad is lost, i am worried',
  "henry is lost, it's been 2 hours",
];

/** T-493 (r3 note 2): in the window, laughs and shrugs are ignored: the number line itself. */
export const WINDOW_LAUGHS: readonly string[] = [
  'help lol',
  'sos jk',
  "i can't breathe lol",
  "lily's hungover and won't wake up",
  "dad collapsed laughing and now he's not getting up",
];
