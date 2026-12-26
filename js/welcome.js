// A short guide that sits on the shelf the first time the app opens.
const h = (t, brk) => ({ k: 'h', lvl: 1, runs: [[t, 0]], ...(brk && { brk: 1 }) });
const p = t => ({ k: 'p', runs: t.split('*').map((s, i) => [s, i % 2]).filter(r => r[0]) });

export function welcomeBook() {
  const blocks = [
    h('Turning pages', true),
    p('Put a finger near the edge of this page and drag it slowly across. The paper bends and follows you, and if you change your mind you can lay it back down. Let go past the middle and the page turns.'),
    p('For a quick turn, tap the right side of the page to go forward or the left side to go back.'),
    p('Hold the iPad sideways to see two pages at once, like an open book. Hold it upright for one large page. You keep your place when you switch.'),
    h('Finding your way', true),
    p('Tap the middle of the page to show the controls, and tap again to put them away. The slider along the bottom moves you quickly through the book.'),
    p('The button with three lines opens the *contents* and your *bookmarks*. To bookmark a page, tap its top right corner. A ribbon marks the spot, and tapping it again takes the ribbon away.'),
    p('At the foot of the screen you can see how much of the chapter is left and how far through the book you are.'),
    p('To look up a word, press and hold it. This works without the internet. In a Dune book you also get a list of Dune words, next to your bookmarks.'),
    h('Reading at night', true),
    p('Tap the middle of the page and then *Aa* to choose the colours. *Cream* and *Lamplight* suit the evening. *Night* and *Ember* are for a dark room. If the iPad’s lowest brightness is still too much, the dimmer below the colours takes it further.'),
    p('For the least blue light, turn on Night Shift as well. It is in the iPad’s Settings under Display and Brightness.'),
    p('The same menu holds the text size, the font, the line spacing, the margins and the style of the page turn.'),
    h('Adding your own books', true),
    p('Go back to the library and tap *Import books*. You can pick several EPUB and PDF files at once from the Files app.'),
    p('A PDF is rebuilt into chapters and flowing text where that is possible. If something looks wrong, open *Aa* and choose *Original pages* to see it exactly as it was made.'),
    p('Your books stay on this iPad. Keep the original files somewhere safe too, because deleting the app from the Home Screen deletes the books inside it.'),
  ];
  const toc = blocks.map((b, i) => [b, i]).filter(([b]) => b.k === 'h').map(([b, i]) => ({ title: b.runs[0][0], depth: 0, b: i }));
  return {
    book: { id: 'welcome', kind: 'guide', title: 'How to use Bedside', author: 'A short guide', cover: null, added: Date.now(), frac: 0, marks: [], view: 'text' },
    content: { blocks, toc, images: {}, lang: 'en' },
  };
}
