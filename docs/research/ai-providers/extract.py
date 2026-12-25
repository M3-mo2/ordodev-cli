#!/usr/bin/env python3
"""Extract visible text and links from saved evidence HTML/JSON (stdlib only)."""
import sys, re, html, json
from html.parser import HTMLParser

class TextExtractor(HTMLParser):
    def __init__(self, show_links=False):
        super().__init__(convert_charrefs=True)
        self.out = []
        self.skip = 0
        self.show_links = show_links
        self.href = None
        self.link_text = []

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style', 'noscript', 'svg', 'template'):
            self.skip += 1
        if tag in ('p','div','section','article','li','tr','td','th','h1','h2','h3','h4','h5','h6','br','pre','table','ul','ol'):
            self.out.append('\n')
        if tag == 'a':
            d = dict(attrs)
            self.href = d.get('href')
            self.link_text = []
        if tag == 'img':
            d = dict(attrs)
            alt = d.get('alt')
            if alt:
                self.out.append(f'[img:{alt}] ')

    def handle_endtag(self, tag):
        if tag in ('script', 'style', 'noscript', 'svg', 'template') and self.skip > 0:
            self.skip -= 1
        if tag in ('p','div','section','article','li','tr','td','th','h1','h2','h3','h4','h5','h6','pre','table','ul','ol'):
            self.out.append('\n')
        if tag == 'a' and self.show_links:
            text = ' '.join(''.join(self.link_text).split())
            if self.href and text:
                self.out.append(f' [{self.href}]')
            self.href = None
            self.link_text = []

    def handle_data(self, data):
        if self.skip:
            return
        if self.href is not None:
            self.link_text.append(data)
        self.out.append(data)

def main():
    path = sys.argv[1]
    show_links = '--links' in sys.argv
    data = open(path, 'rb').read()
    try:
        text = data.decode('utf-8')
    except UnicodeDecodeError:
        text = data.decode('utf-8', 'replace')
    if text.lstrip().startswith(('{', '[')):
        try:
            obj = json.loads(text)
            print(json.dumps(obj, indent=2, ensure_ascii=False)[:200000])
            return
        except Exception:
            pass
    parser = TextExtractor(show_links=show_links)
    parser.feed(text)
    out = ''.join(parser.out)
    out = re.sub(r'[ \t\r\f\v]+', ' ', out)
    out = re.sub(r'\n\s*\n+', '\n', out)
    print(out.strip())

if __name__ == '__main__':
    main()
