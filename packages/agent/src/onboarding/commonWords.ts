/**
 * T-170 r3 (D-055): is a lowercase word after "call me" more likely a word than
 * a name? Used only to ask "call you Tmrw? yes or no" before a rename; a name
 * the sender capitalised, or one that isn't a common word, applies at once.
 * So this list never refuses anything, and a miss costs one confirm line.
 */

/** Frequent English words that read as something other than a name after "call me". */
const COMMON: ReadonlySet<string> = new Set(
  (
    'about above across act add after again against ago all almost alone along already also ' +
    'always am an and another any anyone anything anyway are around as ask at away back bad be ' +
    'because been before being best better big bit both bring busy but by can cause close cold ' +
    'come could day dead did do does done down drunk during each early easy either else end ' +
    'enough even ever every far fast few find fine first for free from full fun get give go ' +
    'gone good got great guess had half happy hard has have he help her here high him his home ' +
    'hot how i if in inside into is it its just keep kind know last late least left less let ' +
    'like little long look lost lot low made make man many may me mean might mine more most ' +
    'much must my need never new next nice night no none nor not nothing now of off often old ' +
    'on once one only open or other our out outside over own part past pay place quick quite ' +
    'rather ready real really rich same say see seen self set she should show sick side since ' +
    'small so some soon sorry start stay still such sure take tell than thank thanks that the ' +
    'their them then there these they thing think this those though through till time tired ' +
    'to together told too top true try under until up upon us use very wait want was way we ' +
    'well went were what when where which while who whole why will with without work would ' +
    'wrong yes yet you young your yours home house hotel room bed boss chief champ captain ' +
    'king queen legend sir madam maam miss mister dad mom mum daddy mommy papa mama bro sis ' +
    'cutie honey sweetie darling love dear hun hon buddy pal mate dude girl boy kid baby babe'
  ).split(' '),
);

/** Texting abbreviations and slang ("tmrw", "thx", "lmao"). */
const TEXTING: ReadonlySet<string> = new Set(
  (
    'tmr tmrw tmrrw tmw 2moro 2day tn tonite thx thnx tx ty tysm np pls plz lol lmao lmfao ' +
    'rofl omg omfg idk idc ikr imo imho tbh ngl fr frfr ong smh brb btw bc cuz cos fyi jk ' +
    'nvm ofc ok okk okay k kk ya yea yeah yep yup nah nope sup wyd hbu wbu ttyl gtg g2g asap ' +
    'eta irl lowkey highkey bet sus mood vibe vibes yolo fomo bae bestie fam haha hahaha hehe ' +
    'lmk gonna wanna gotta kinda sorta dunno lemme gimme ur u r y'
  ).split(' '),
);

const VOWEL = /[aeiouy]/u;

/** A lowercase word that is probably a word or a texting abbreviation, not a name. */
export function isCommonWord(word: string): boolean {
  const w = word.toLowerCase().replace(/\.$/u, '');
  if (COMMON.has(w) || TEXTING.has(w)) return true;
  // No vowel at all reads as an abbreviation ("tmrw", "thx", "brb").
  return /^\p{L}+$/u.test(w) && !VOWEL.test(w);
}
