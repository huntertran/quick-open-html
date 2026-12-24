import assert from 'node:assert/strict';
import { findReferences } from '../../src/server/references';

describe('findReferences', () => {
  it('finds relative URLs in HTML, inline styles and scripts', () => {
    const html = `<link href="../a.css?v=1"><img src='img/b%20c.png'><img srcset="d.png 1x, ../e.png 2x">
      <style>x { background: url(../f.png) }</style><script type="module">import '../g.js';</script><video poster=h.jpg>`;
    assert.deepEqual(findReferences('/r/p/i.html', html).sort(), [
      '/r/a.css', '/r/e.png', '/r/f.png', '/r/g.js', '/r/p/d.png', '/r/p/h.jpg', '/r/p/img/b c.png',
    ]);
  });
  it('ignores URLs that are not relative', () => {
    assert.deepEqual(findReferences('/r/i.html', '<a href="https://x.y/z"><a href="//x/y"><a href="/etc/passwd"><a href="#t"><img src="data:x">'), []);
  });
  it('follows CSS and JS imports', () => {
    assert.deepEqual(findReferences('/r/c/a.css', '@import "b.css"; x { src: url("../f.woff2") }').sort(), ['/r/c/b.css', '/r/f.woff2']);
    assert.deepEqual(findReferences('/r/c/a.js', "import x from './b.js'; await import('../d.js')").sort(), ['/r/c/b.js', '/r/d.js']);
  });
});
