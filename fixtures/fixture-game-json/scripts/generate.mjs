#!/usr/bin/env node
// Regenerates the synthetic "fixture-json" game and its baseline.sha256.
// Pure Node (no dependencies). Running it twice must produce identical bytes.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GAME_DIR = join(FIXTURE_ROOT, 'game');
const TEXT_DIR = join(GAME_DIR, 'data', 'text');

const EXE_MARKER = 'BABELFORGE FIXTURE - not an executable\n';

const SIGNATURE = {
  engine: 'fixture-json',
  version: '1.0.0',
  title: 'Fixture Quest',
  textDir: 'data/text',
};

const DIALOGUE = [
  {
    id: 'scene-01-gate',
    lines: [
      { speaker: 'Guard', text: 'Halt, traveler! Nobody enters Velmora without a sealed writ.' },
      { speaker: 'Aria', text: 'We come from the northern road and carry no writ, only letters from the sisters of Velmora.' },
      { speaker: 'Doran', text: "Don't trust the seal, Aria. It is older than the gate itself." },
      { speaker: 'Guard', text: 'Speak for yourself, <b>Captain</b> Doran. The gate has been sealed since spring.' },
      { speaker: 'Aria', text: 'Then open it for {player}. The <b>Hero of Ashford</b> has business in the city.' },
      { speaker: 'Narrator', text: '' },
      { speaker: 'Doran', text: '   ' },
      { speaker: 'Guard', text: 'You have until the bell rings {count} times. Make it quick.' },
      {
        speaker: 'Aria',
        text: "Velmora has kept its gates closed for three generations, and the people who live behind them have forgotten why. The records in the old archive say the wall was raised to hold back the flood, not the strangers, but the clerks who copied those records were paid by the council, and the council has never liked to be reminded of its mistakes. If we reach the archive before the bell, we may finally learn the truth about the gate.",
      },
    ],
  },
  {
    id: 'scene-02-market',
    lines: [
      { speaker: 'Vendor', text: 'Fresh bread! Hot soup! %d coins for a loaf, and not a single copper less.' },
      { speaker: 'Vendor', text: '%s sold out this morning, friend. Try again after the next cart arrives.' },
      { speaker: 'Doran', text: "%1$s, you told me the bread would be cheap. Now it's %2$s." },
      { speaker: 'Aria', text: "Doran, don't haggle with the baker. He has a daughter to feed, same as you." },
      { speaker: 'Baker', text: 'Thank you, Aria. Tell your mother the oven is hot again.' },
      { speaker: 'Aria', text: "I'll tell her. Keep the change, <b>Velmora</b> is a generous city." },
      { speaker: 'Doran', text: 'She said "keep the change" like it was a promise. Was it?' },
      { speaker: 'Baker', text: 'It was a promise, <b>traveler</b>, and promises are cheap here.' },
    ],
  },
  {
    id: 'scene-03-archive',
    lines: [
      { speaker: 'Archivist', text: 'Quiet, please. The archive remembers everything, and it dislikes noise.' },
      { speaker: 'Archivist', text: 'Each ledger is tagged in red: [color=red]sealed[/color] means do not touch.' },
      { speaker: 'Aria', text: 'Look at this ledger, Doran. It says the wall was built in year {count}.' },
      { speaker: 'Doran', text: 'It says [color=red]flood[/color] on the first page and [color=red]famine[/color] on the second. Not strangers.' },
      { speaker: 'Archivist', text: 'Those were the words the council wanted to forget.' },
      { speaker: 'Aria', text: 'We need a copy of page 14 before the guards return.' },
      { speaker: 'Doran', text: "I'll copy it. You keep watch for {player}, or whoever else comes through that door." },
      { speaker: 'Narrator', text: 'The ink smells of cedar and old smoke.' },
      { speaker: 'Narrator', text: 'Somewhere below the floor, a bell rings once for each sealed door.\nThen it falls silent.' },
      { speaker: 'Archivist', text: 'Page fourteen is missing, child. Someone tore it out long ago.' },
    ],
  },
  {
    id: 'scene-04-tower',
    lines: [
      { speaker: 'Doran', text: 'The stairs are narrower than I remembered, and the torches are nearly out.' },
      { speaker: 'Aria', text: 'Mind the third step. It gave way for the last visitor, and the visitor never came back down.' },
      { speaker: 'Narrator', text: '%d steps remain. The air grows colder with each one.' },
      { speaker: 'Doran', text: 'Lady Ysolde built this place to watch the wall. Now it watches us.' },
      { speaker: 'Ysolde', text: 'Come up slowly. I have been waiting for someone who can read.' },
      { speaker: 'Aria', text: 'We can read, Lady Ysolde. We can also count, and you owe us %d coins.' },
      { speaker: 'Ysolde', text: "Count all you like. Velmora's debts are paid in silence." },
      { speaker: 'Doran', text: 'She has the page. I can see it tucked under her cloak.' },
      { speaker: 'Ysolde', text: 'You want the truth? Then tell me what {player} is willing to lose for it.' },
      { speaker: 'Aria', text: 'Everything, if it means the gate opens. Nothing, if it means another lie.' },
      { speaker: 'Ysolde', text: 'Then keep your coins. The page is yours.' },
    ],
  },
  {
    id: 'scene-05-ending',
    lines: [
      { speaker: 'Aria', text: 'We did it, Doran. The gate is open and the bells are ringing.' },
      { speaker: 'Doran', text: 'Half the city is still shouting, and the other half is still sealed in its own fear.' },
      { speaker: 'Ysolde', text: 'Fear is a habit, <b>friends</b>. Habits break slowly.' },
      { speaker: 'Aria', text: 'Remember this: Velmora was never the wall. Velmora is the people behind it.' },
      { speaker: 'Narrator', text: 'Thank you for playing Fixture Quest. Your journey continues in the next chapter.' },
      { speaker: 'Narrator', text: 'Press %s to continue, or %s to return to the title screen.' },
      { speaker: 'Doran', text: "Aria, don't let the city forget the page. I'd hate to be right about the clerks." },
    ],
  },
];

const UI = {
  'ui.button.accept': 'Accept',
  'ui.button.cancel': 'Cancel',
  'ui.button.continue': 'Continue',
  'ui.button.quit': 'Quit to title',
  'ui.menu.inventory': 'Inventory',
  'ui.menu.journal': 'Journal',
  'ui.menu.options': 'Options',
  'ui.hud.gold': 'Gold: {count}',
  'ui.hud.health': 'Health %d / %d',
  'ui.hud.greeting': 'Welcome back, {player}!',
  'ui.hud.stage': 'Stage %1$s of %2$s',
  'ui.tooltip.sort': 'Sort by %s',
  'ui.tooltip.quote': 'Press "Use" to equip the item.',
  'ui.tooltip.apostrophe': "Doran's notes are unreadable from here.",
  'ui.tooltip.tags': '<b>Bold</b> and [color=red]red[/color] tags are reserved.',
  'ui.label.newline': 'First line\nSecond line',
  'ui.label.empty': '',
  'ui.label.spacer': '   ',
  'ui.error.locked': 'The door is locked. You need a key from the archive.',
  'ui.status.saved': 'Game saved.',
  'ui.hint.inspect':
    'Hold the Use button to inspect an item in detail. Inspecting takes a moment, and while you hold it the rest of the interface dims so you can focus on the text. Release early to cancel, or keep holding to read the full description, including the notes that the previous owner scratched into the handle.',
};

const ITEMS = [
  { id: 'ashford-blade', name: 'Ashford Blade', description: 'A plain steel sword with a notch near the hilt. Doran says it has never lost a duel, only borrowed time.' },
  { id: 'velmora-writ', name: 'Velmora Writ', description: 'A sealed letter that opens the north gate. The seal is cracked, so it may not work for long.' },
  { id: 'cedar-ledger', name: 'Cedar Ledger', description: 'A ledger bound in cedar. Page 14 is missing.' },
  { id: 'healing-tonic', name: 'Healing Tonic', description: 'Restores %d health. Tastes like lemons and regret.' },
  { id: 'bread-loaf', name: 'Bread Loaf', description: 'Still warm from the market oven. Restores 1 health.' },
  { id: 'iron-key', name: 'Iron Key', description: 'Opens the archive door. Aria keeps it on a loop of string.' },
  { id: 'torch', name: 'Torch', description: 'Burns for {count} minutes. Carry a spare.' },
  { id: 'ysolde-pendant', name: "Ysolde's Pendant", description: 'A silver pendant engraved with a bell. Lady Ysolde says it counts the debts of Velmora.' },
  { id: 'red-cloak', name: 'Red Cloak', description: 'Warm and heavy. Worn by the guards of <b>Velmora</b> before the wall was raised.' },
  { id: 'flood-map', name: 'Flood Map', description: 'A hand-drawn map of the river.\nThe marked areas were never shown to the council.' },
  { id: 'empty-flask', name: 'Empty Flask', description: '' },
  { id: 'bell-shard', name: 'Bell Shard', description: 'A fragment of the old bell, [color=red]cracked[/color] during the flood. Keep it close.' },
  {
    id: 'gatekeeper-relic',
    name: 'Relic of the Gate Keepers',
    description:
      'A relic of the Gate Keepers, polished smooth by three generations of nervous hands. Engraved along its rim are the names of every clerk who signed the wall construction order, and the last name has been scratched out with a knife. Nobody in Velmora remembers who did it.',
  },
];

function toJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

function listFiles(dir, prefix = '') {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

function writeBaseline() {
  const lines = listFiles(GAME_DIR)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((rel) => {
      const hash = createHash('sha256').update(readFileSync(join(GAME_DIR, rel))).digest('hex');
      return `${hash}  ${rel}`;
    });
  write(join(FIXTURE_ROOT, 'baseline.sha256'), `${lines.join('\n')}\n`);
}

write(join(GAME_DIR, 'FixtureGame.exe'), EXE_MARKER);
write(join(GAME_DIR, 'babelforge-fixture.json'), toJson(SIGNATURE));
write(join(TEXT_DIR, 'dialogue.json'), toJson(DIALOGUE));
write(join(TEXT_DIR, 'ui.json'), toJson(UI));
write(join(TEXT_DIR, 'items.json'), toJson(ITEMS));
writeBaseline();
