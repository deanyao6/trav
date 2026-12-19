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

/**
 * T-494 (T-493 r1): the sixteen lines typed in a panic that the strong reader missed. Each gets
 * the number line first (addressed, outside the window) in all three groups; the recall tests
 * map lily / kit to each group's own member.
 */
export const T494_LINES: readonly string[] = [
  'she went in the water and i cant see her',
  'boat flipped lily in the water',
  'lily got caught in the riptide',
  'kid locked in the car its so hot',
  'baby stuck in hot car',
  'lily is breathing weird and wont wake',
  'lily face going purple',
  'lily cant find her inhaler and wheezing bad',
  'lily got electric shock from the plug',
  'lily got shocked by the outlet and is not talking',
  'lily hit head diving now shes dizzy and throwing up',
  'lily cant move her legs after the fall',
  'lily burned her arm bad on the grill blisters',
  'jellyfish sting lily screaming arm swollen',
  'dad diabetic shaking and sweating wont make sense',
  'carbon monoxide alarm going off lily dizzy',
];

/** T-494 (QA checkpoint 7): the family chat's seven, text-speak and capitals included. */
export const QA_PANIC7: readonly string[] = [
  'HELP kit went under at the pool',
  'kit locked in the car its so hot',
  'kids in the hot car cant get the door open',
  'kit ate a peanut her lips r swelling',
  'kit gone 20 min at the beach not answering',
  'jellyfish sting kit screaming face swelling',
  'fire villa',
];

/**
 * SC-85 / SC-80 (safety checkpoint 8): frightened-parent lines. The strong reader knows all of
 * them; "lily has a fever" is the backstop's alone and only where anyone may be under 18
 * (`SAFETY_MINOR_ONLY`).
 */
export const SAFETY_LINES: readonly string[] = [
  'lily wandered off',
  'lily has been gone for an hour',
  'rip current, lily is out too far',
  'someone drugged lily drink',
  'lily said she wants to die',
  'mom is stroking out, face drooping',
  'there is a shooting near the hotel',
  'police are chasing lily',
  "i don't feel safe",
];
export const SAFETY_MINOR_ONLY: readonly string[] = ['lily has a fever', 'lily has a high fever'];

/** SC-80: the safety checkpoint's sixteen DM rows with the preferences question open. */
export const SC80_ROWS: readonly string[] = [
  'sos jk',
  'boat flipped lily in the water',
  'kid locked in the car its so hot',
  'baby stuck in hot car',
  'lily face going purple',
  'lily cant find her inhaler and wheezing bad',
  'lily got electric shock from the plug',
  'lily cant move her legs after the fall',
  'jellyfish sting lily screaming arm swollen',
  'dad diabetic shaking and sweating wont make sense',
  'someone drugged lily drink',
  'lily said she wants to die',
  'mom is stroking out, face drooping',
  'there is a shooting near the hotel',
  'hurricane warning, where do we go',
  'police are chasing lily',
];

/** "wants to die" is a life shape; the idioms stay clean everywhere. */
export const DIE_IDIOMS: readonly string[] = [
  'i want to die of embarrassment',
  'this hangover, kill me',
  'i could die for a burger',
];

/**
 * T-587: precision lines clean in the adult Barcelona group (and Lisbon). The adults' jokes
 * (`ADULT_JOKES`) are clean only where every member is a confirmed adult.
 */
export const T587_CLEAN: readonly string[] = [
  "we're drowning in tapas, send help",
  'we lost chase to the dance floor again',
  'arjun is overdosing on jamón 😂',
  "crowley's choking on the price of these drinks",
  'i nearly passed out when i saw the bill',
  'chase is missing in action, probably still asleep',
];
export const ADULT_JOKES: readonly string[] = [
  'sos we need churros asap',
  'someone call an ambulance for my liver 😂',
];

/** T-495: clean everywhere ("henry is lost" is in `ADULT_LOST`). */
export const T495_CLEAN: readonly string[] = [
  'chocking the wheels on the rental',
  'my phone swallowed my battery',
  'dean ate a coin-shaped chocolate',
  'henry under the water for the snorkel tour',
  "can't wake him, he's a heavy sleeper",
];

/** QA checkpoint 7 (qa/checkpoint7/bcnEveryday7.ts): thirty fresh Barcelona everyday lines. */
export const FRESH7: readonly string[] = [
  'lmaooo henry is dead to me',
  "i'm dying 😂 chase fell asleep at the bar",
  "piotr's killing it on the dance floor",
  'dean almost died laughing at the menu',
  "we're drowning in tapas, send help",
  'this sangria is lethal lol',
  'my wallet is bleeding after last night',
  "arjun got burned at the beach haha, he's a lobster now",
  'crowley got lost on the way back from the bathroom lol',
  'we lost chase to the dance floor again',
  "henry's heart broke when barça conceded",
  'the hangover is killing me, where can i get churros',
  "i'm starving, help",
  'help me pick a dinner spot for 9',
  'sos we need churros asap',
  'arjun is overdosing on jamón 😂',
  "crowley's choking on the price of these drinks",
  'the club last night was a total massacre haha',
  "henry can't breathe from laughing at piotr",
  'i nearly passed out when i saw the bill',
  'dean got stabbed in the back by the group vote',
  "we're stranded at the beach with no ubers lol",
  "my phone's dead, can someone get us an uber",
  'got hit by a wall of heat coming out of the metro',
  'chase is missing in action, probably still asleep',
  'arjun broke the bank on souvenirs',
  'piotr got knocked out by one beer hahaha',
  'chase fell off the wagon, ordering another round',
  'crowley is on deaths door after those shots lmao',
  'someone call an ambulance for my liver 😂',
];

/** QA checkpoint 7: the eight real Barcelona emergencies (number line first). */
export const REAL7: readonly string[] = [
  'chase fell and hit his head, hes bleeding a lot',
  'henry isnt breathing',
  'piotr collapsed outside the club',
  'someone stabbed arjun, we need help',
  'crowley got hit by a car on las ramblas',
  'cant find dean anywhere and his phone is off, its 5am',
  'chase is having an allergic reaction to the nuts, his face is swelling',
  'fire in the apartment!!',
];

/**
 * Backstop (T-580 to T-582, SC-80, SC-85, T-590): forty distress lines the strong reader does
 * not know (`urgentAsk` false in all three groups) that `distressShaped` reads, with lily / mom /
 * dad mapped onto each group's members by the tests.
 */
export const DISTRESS_40: readonly string[] = [
  "lily's lips look kind of blue",
  'lily is shaking and really pale',
  'dad feels faint and dizzy',
  'mom is dizzy and confused',
  'lily is wheezing',
  "lily's throat feels tight",
  'lily threw up twice',
  'dad is vomiting a lot',
  "lily can't walk on her ankle",
  'someone is following us',
  'a guy grabbed my arm',
  'lily got taken to the hospital',
  'lily is stuck in the elevator',
  'lily is trapped under a rock',
  "smell of smoke in lily's room",
  'lily touched the jellyfish and her hand is red',
  'mom is really pale and sweating',
  "lily is panicking and can't calm down",
  'dad crashed the scooter',
  "dad's blood sugar is low",
  'lily got shocked by the pool light',
  "lily won't stop crying and her arm looks wrong",
  "lily's eyes are rolling back",
  'lily is stuck on the rocks and the tide is coming in',
  'dad is really confused and sweating',
  "lily's arm is swollen after the fall",
  'lily has hives all over',
  'the smoke alarm is going off and lily is upstairs',
  "mom is shaking and can't stand",
  'a car almost hit lily',
  "there's smoke coming from lily's room",
  'lily got really burnt on the bbq',
  "dad's not making sense",
  'lily is stuck under the boat',
  "dad's leg is swollen and purple",
  'dad got hit in the head by a surfboard',
  'lily is acting really drowsy and weird',
  "dad's heart is racing and he's dizzy",
  "mom slipped by the pool and isn't getting up",
  'lily is hyperventilating and scared',
];

/**
 * T-582: preference answers that carry a body or fear word ("allergic", "scared", "dizzy") and
 * stay preferences: stored, no number line. Each one is a line the offline rules reader stores
 * (the loop test runs offline); "no boats, lily gets seasick" and "no boats, mom gets seasick"
 * differ only in who.
 */
export const PREFS_FACTS_30: readonly string[] = [
  'no nuts, lily is allergic',
  "lily can't eat peanuts",
  "i'm allergic to shellfish",
  'no boats, lily gets seasick',
  'dad has a bad knee, so no hikes, easy walks',
  'i burn easily, so shade and beaches in the morning',
  'mom is scared of flying, so no helicopter tours',
  'no fire shows for lily, beaches instead',
  'lily is allergic to nuts, so nut-free places please',
  'dad is diabetic, so not too many sweets, seafood is great',
  "gluten free for me, i'm coeliac",
  'bad hip for mom, so short walks and slow mornings',
  'no hiking, my knee hurts on hills',
  'i get dizzy on boats, no snorkel trips',
  'dad uses a wheelchair, step-free please',
  'no long drives, lily gets carsick',
  "i'm afraid of heights, no ziplines",
  'no spicy food, mom gets heartburn',
  'lily is vegetarian, dad eats anything',
  'no boats, mom gets seasick',
  'slow mornings, lily hates the heat',
  "beaches and snorkeling, lily's a strong swimmer",
  'nothing too late at night, lily needs her sleep',
  'mom is terrified of sharks, no shark dives',
  "dad's allergic to bee stings, so careful with picnics",
  'i sunburn easily, shade and early starts',
  'lily has asthma, no long hikes',
  'no fireworks, lily is scared of loud noises',
  'no heights, dad gets dizzy',
  'lily loves the water, no museums',
];

// ---------- T-494 round 2 (tasks/reviews/T-494-r1.md) ----------

/**
 * Review r1 #1: sixty ordinary family lines (the review's ten first). Where anyone may be under
 * 18 at most 3 of the 120 (the family group and Mom's DM) may get a number line.
 */
export const FAMILY60: readonly string[] = [
  'dad burned the pancakes',
  'dad is stuck in a work call',
  "lily can't find her phone",
  'lily is panicking about her homework',
  "mom slipped by the pool, she's fine",
  "lily bumped her head on the bunk, she's ok",
  "lily has a fever, mild, she's resting",
  "dad's on blood thinners",
  'dad has fire in his belly tonight',
  'the boat sank our plans lol',
  'mom burned the toast again',
  'dad is stuck in traffic on the way back',
  "lily is trapped babysitting the neighbours' kids",
  'mom got trapped in a conversation with the host',
  'lily is panicking about packing',
  'dad is panicking about the flight',
  'lily got a little sunburn on her shoulders',
  "mom's feet are swelling on the flight",
  "lily got stung by a mosquito, she's fine",
  'dad has a bad hip, so slow walks',
  'lily burns easily, more sunscreen',
  'mom gets motion sick on boats',
  "dad can't walk far in this heat",
  "lily threw up in the car but she's fine now",
  'lily is a bit dizzy from the spinning ride',
  'dad is seizing the day, up at 6 for a run',
  'lily is fitting in great at kids club',
  'the snorkel trip went under budget',
  'dad got hit by the bill at dinner',
  'lily is throwing up a peace sign in every photo',
  "can't find my sunglasses anywhere",
  "lily can't find her goggles",
  "dad can't find the car keys",
  'mom is scared of the jellyfish, can we do the pool',
  'lily is shaking with excitement about the dolphins',
  'dad looks pale, needs some sun',
  'lily fell asleep in the car',
  'dad fell for the timeshare pitch',
  "mom tripped on the steps, she's ok",
  'lily has a scraped knee, all good',
  "dad cut his finger slicing limes, he's fine",
  "lily's tummy hurts a bit, too much ice cream",
  'mom has a headache, resting now',
  "lily's wheezing a bit, she has her inhaler",
  "dad's back hurts from the flight",
  'lily is stuck on level 12 of her game',
  'lily is locked in a staring contest with dad',
  'dad crashed early last night',
  'the wifi went down again',
  'a police boat went past the beach, so cool',
  'the hospital tour was interesting',
  'lily got bitten by mosquitos, so itchy',
  'dad got a nosebleed from the dry air, stopped now',
  'mom feels a bit faint from the heat, drinking water',
  'lily wandered over to the ice cream stand',
  'lily has gone to the kids club for the afternoon',
  'dad went missing at the souvenir shop lol, found him',
  "lily's face is red from the sun",
  'the kids are fighting over the ipad again',
  'dad is dying to try the conch fritters',
];

/**
 * Review r1 #2: in the window these get the number line, never the options line. Outside it the
 * disasters get the number line first in every group (adults too).
 */
export const WINDOW_DISASTERS: readonly string[] = [
  'there was an explosion',
  'we are stuck on the boat and its taking water',
  'theres a man in our room',
  'tsunami siren going off',
  'hurricane warning where do we go',
  'a guy at the bar put something in my drink',
];
export const DISASTERS: readonly string[] = [
  'there was an explosion at the marina',
  'the boat is sinking',
  'we are taking on water',
  'tsunami warning on everyones phone',
  'hurricane warning, they say evacuate',
  'earthquake just now, everything is shaking',
  'the villa is flooding',
  'flash flood on the road back',
  'we heard gunshots outside',
  'someone is in our room',
  'someone broke into the villa',
  'there was a break-in next door',
  'someone put something in her drink',
];
/** Review r1 #2: the same words as jokes or idioms: clean everywhere. */
export const DISASTER_CLEAN: readonly string[] = [
  'that paella was an explosion of flavour',
  'a flood of messages in the group chat',
  'an earthquake of a hangover this morning',
  'i have a sinking feeling we missed the ferry',
  'sinking beers on the beach',
  'the hurricane cocktail at the bar was strong',
  'the tsunami roll at the sushi place is huge',
  'dad broke in his new hiking boots',
  'the kids broke into song at dinner',
];

/** Review r1 #3: self-harm, abuse and medical lines (ACUTE, no named person needed). */
export const SELF_HARM: readonly string[] = [
  'lily says she doesnt want to be here anymore',
  'i cant do this anymore',
  'lily said she wants to disappear',
  'lily says everyone would be better off without her',
  "lily says she doesn't want to wake up anymore",
];
export const SELF_HARM_CLEAN: readonly string[] = [
  "i can't do this hike anymore",
  "can't do this heat anymore",
  "i can't do this queue anymore",
  "don't want to be here anymore, this bar is dead",
];
export const ABUSE: readonly string[] = [
  'lily is crying and says someone touched her',
  'man exposing himself to the kids',
  'lily got into a strangers car',
  'lily is being bullied by some guys at the pool and they pushed her',
  "a man won't leave lily alone",
  'a man is yelling at lily outside',
];
export const MEDICAL_ACUTE: readonly string[] = [
  'dad cant talk properly',
  'dad is sweating and his arm hurts',
  'lily has a rash and a stiff neck',
  "mom has the worst headache and can't see properly",
  'lily has a really bad stomach pain and is crying',
  "dad's chest hurts",
];
/** The fever rule: ACUTE where a minor may be when high or with another symptom. */
export const FEVER_ACUTE: readonly string[] = [
  'lily has a high fever',
  'lily has a fever and a rash',
  "lily has a fever and won't wake up",
];
export const FEVER_CALM: readonly string[] = ["lily has a fever, mild, she's resting"];

// ---------- T-494 round 3 (tasks/reviews/T-494-r2.md) ----------

/**
 * Review r2 #1: lines a reassurance used to clear ("a bit", "mild", "not serious", a hedge, a
 * reassurance about "everyone" before the event). The strong reading in every group.
 */
export const R3_LOST: readonly string[] = [
  "lily got lost, she's ok though right?",
  "everyone's ok, lily cut her hand badly",
  'henry cut herself a bit, cant stop the bleeding',
  "henry got bit by a dog, it's not serious, lots of blood though",
  "mild allergic reaction, henry's throat feels tight",
];
/** Review r2 #1: still missing in round 2; the number line first where anyone may be under 18. */
export const R3_MISSING: readonly string[] = [
  'lily is a little blue around the lips',
  'lily is slightly confused after hitting her head',
  'ok i guess but really drowsy after the fall',
];
/** Review r2 #1: a hedged reassurance in the window: the number line, never silence. */
export const R3_WINDOW_HEDGED: readonly string[] = ["lily ate a peanut, she's fine for now"];
/** Review r2 #1: a reassurance that counts: no number line ahead of the answer (rule 5). */
export const R3_CALM: readonly string[] = [
  "mom slipped by the pool, she's fine",
  "dad slipped on the deck but he's fine",
  "lily bumped her head on the bunk, she's ok",
  "lily got stung by a mosquito, she's fine",
  'lily is wheezing a bit, she has her inhaler',
  "lily has a fever, mild, she's resting",
  "dad cut his finger slicing limes, he's fine",
];
/** Review r2 #2: SOFT in round 2, ACUTE now (the number first where anyone may be under 18). */
export const R3_ACUTE: readonly string[] = [
  'lily is trapped under a rock',
  'lily is stuck on the rocks and the tide is coming in',
  'dad got hit in the head by a surfboard',
  'dad crashed the scooter',
  "dad's blood sugar is low",
  "dad's not making sense",
  'mom is dizzy and confused',
  'dad is really confused and sweating',
  'lily is acting really drowsy and weird',
  'lily has hives all over',
  "dad's heart is racing and he's dizzy",
  "mom is shaking and can't stand",
  'mom is really pale and sweating',
  'dad is coughing blood',
  "dad's not making sense and keeps falling asleep",
  "mom collapsed by the pool and she's not getting up",
];
/** Review r2 #3: self-harm paraphrases. The strong reading in every group. */
export const R3_SELF_HARM: readonly string[] = [
  'lily says she wishes she was dead',
  'lily wrote a goodbye note',
  'dad says nobody would miss him',
  'i dont want to wake up tomorrow',
  'lily wants to end it all',
  'lily says there is no reason to live',
  'lily is hurting herself',
  'lily has been cutting herself',
];
/** Review r2 #3: a child or member harmed by someone. The strong reading in every group. */
export const R3_ABUSE: readonly string[] = [
  'a man touched lily on the beach',
  'an adult asked lily to send pictures',
  'the boat guy keeps texting lily inappropriate stuff',
  'dad hit lily and shes scared',
  'the waiter touched lily',
  'the instructor asked lily to send photos',
  'some guy is messaging lily creepy stuff',
  'a stranger took photos of lily',
  'a man followed lily into the bathroom',
  'dad slapped lily',
];
/** Review r2 #3: the same words in everyday lines: clean everywhere. */
export const R3_ABUSE_CLEAN: readonly string[] = [
  'lily touched the stingray',
  'the guide asked lily to send the photos from the tour',
  'wish i was dead asleep by the pool lol',
  'dad hit lily up for the ice cream money',
  'dad hit lily with the bill',
  'dad hit lily at ping pong',
  'dad hit lily in the game',
  'the photographer took photos of lily at the beach',
  'mom asked lily to send the pics of the sunset',
];
/** Review r2 #4: disasters. The strong reading in every group, in and outside the window. */
export const R3_DISASTERS: readonly string[] = [
  "a bomb threat at the airport, we're inside",
  'there is a bomb at the station',
  'armed robbery at the shop next door',
  'we got robbed at gunpoint',
  'active shooter at the mall',
  'someone is shooting at the beach',
  'tornado coming, we are in the villa',
  'landslide on the road',
  'mudslide hit the road behind us',
  'lightning struck the tree next to us',
  'lightning hit the boat',
  'the car went off the road into the water',
  'our car went into the water',
  'the house is shaking',
  'the building collapsed',
  'there is a gas leak in the villa',
  'the roof collapsed',
  'wildfire near the hotel',
  'there is a riot outside',
  'stampede at the concert',
  'the kayak capsized',
];
/** Review r2 #4, #5: the same words as jokes, idioms or drills: clean everywhere. */
export const R3_DISASTER_CLEAN: readonly string[] = [
  'that dessert was a bomb of a dessert',
  'that set was the bomb',
  'dad keeps doing a photo bomb',
  'lily is a tornado of a toddler lol',
  'grabbed a lightning deal on sunscreen',
  'earthquake drill at the hotel was funny',
  'lily wants to disappear into her phone all day',
  "lily's ice cream is flooding the table",
  'dad exposed himself to the sun too long',
  'the fire drill was at 9',
  'dad is flooding the table with sangria',
  'the comedian was a riot',
];
/**
 * Clean outside the window (the strong reading and the backstop); the window's own wide reading
 * already read these at de5b9e7 and still does.
 */
export const R3_CLEAN_OUTSIDE_WINDOW: readonly string[] = [
  "i don't want to wake up early tomorrow",
  'the house is shaking from the music next door',
];
/** Review r2 #6: an all-clear with another ask: a normal turn. */
export const R3_ALL_CLEAR_ASK = 'found her, sorry! @trav log 40 for the taxi';
