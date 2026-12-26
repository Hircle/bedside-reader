// A short guide that sits on the shelf the first time the app opens.
const h = (t, brk) => ({ k: 'h', lvl: 1, runs: [[t, 0]], ...(brk && { brk: 1 }) });
const p = t => ({ k: 'p', runs: t.split('*').map((s, i) => [s, i % 2]).filter(r => r[0]) });

export function welcomeBook() {
  const blocks = [
    h('Turning pages', true),
    p('Put a finger near the edge of this page and drag it slowly across. The paper bends and follows you, and if you change your mind you can lay it back down. Let go past the middle and the page turns.'),
    p('For a quick turn, tap the right side of the page to go forward or the left side to go back. If you lie on one side, there is a setting that lets you tap either side to go forward.'),
    p('Hold the iPad sideways to see two pages at once, like an open book. Hold it upright for one large page. You keep your place when you switch.'),
    h('Finding your way', true),
    p('Tap the middle of the page to show the controls, and tap again to put them away. The slider along the bottom moves you quickly through the book. After any jump, the same panel has a way back to the page you left.'),
    p('The button with three lines opens the *contents* and your *bookmarks*, and the words you have looked up. To bookmark a page, tap its top right corner. A ribbon marks the spot, and tapping it again takes the ribbon away.'),
    p('The magnifying glass searches the book. It only looks as far as the page you’re on, so it can’t give anything away, unless you ask for the whole book.'),
    p('At the foot of the screen you can see how much is left before the chapter ends, or before the next break. Tap it to see minutes instead of pages, and again to hide it. It learns your pace as you read.'),
    p('To look up a word, press and hold it. This works without the internet. In a Dune book there is also a list of Dune words, under *Words*.'),
    p('Tap the small number or star beside a sentence to read its note without leaving the page.'),
    h('Reading at night', true),
    p('Tap the middle of the page and then *Aa* to choose the colours. *Cream* and *Lamplight* suit the evening. *Night* and *Ember* are for a dark room. If the iPad’s lowest brightness is still too much, the dimmer below the colours takes it further.'),
    p('For the least blue light, turn on Night Shift as well. It is in the iPad’s Settings under Display and Brightness.'),
    p('The same menu holds the text size, the font, the line spacing, the margins and the style of the page turn. Under *More options* you can have the colours change by themselves in the evening, or dim the screen by sliding a finger along the left edge.'),
    h('Adding your own books', true),
    p('Go back to the library and tap *Import books*. You can pick several EPUB and PDF files at once from the Files app.'),
    p('A PDF is rebuilt into chapters and flowing text where that is possible. If something looks wrong, open *Aa* and choose *Original pages* to see it exactly as it was made.'),
    p('Your books stay on this iPad. Keep the original files somewhere safe too, because deleting the app from the Home Screen deletes the books inside it. *Backup*, in the library, saves your places and bookmarks to a small file you can keep elsewhere.'),
  ];
  const toc = blocks.map((b, i) => [b, i]).filter(([b]) => b.k === 'h').map(([b, i]) => ({ title: b.runs[0][0], depth: 0, b: i }));
  return {
    book: { id: 'welcome', kind: 'guide', title: 'How to use Bedside', author: 'A short guide', cover: null, added: Date.now(), frac: 0, marks: [], view: 'text' },
    content: { blocks, toc, images: {}, lang: 'en' },
  };
}
