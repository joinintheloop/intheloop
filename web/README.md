# The public site

Hand-written static pages in the app's own look (the Open O identity, `brand/`): `index.html`, `starting-points.html`, `setup.html`, `privacy.html`, `built.html`, `404.html`. No framework and no build step.

- **Preview:** `python3 -m http.server -d web 8791`, then open http://127.0.0.1:8791.
- **Deploy:** `web/deploy.sh` (Cloudflare, an assets-only Worker, free). It needs `npx wrangler login` once on this Mac.
- **The video** isn't in this repo. `deploy.sh` copies it into `web/media/` (gitignored) from the private companion repo or `$SITE_MEDIA`.
- **Until launch** every page carries `noindex` and `robots.txt` disallows everything; `docs/PUBLIC-RELEASE.md` says when to lift both.
- `open-o.css` and `assets/` are drawn by `brand/tools/openo.py`; don't edit them by hand.
