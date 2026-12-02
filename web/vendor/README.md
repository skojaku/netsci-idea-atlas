# Vendored libraries

- `helios-web/`: helios-web 0.10.9 (`dist/` of the npm package, without source maps and sample data).
- `helios-network/`: helios-network 0.10.4 (`dist/helios-network.js`, its worker and the WebAssembly core).

Both are by Filipi N. Silva and contributors, MIT license (`helios-network/LICENSE`; helios-web declares
MIT in its package.json), https://github.com/filipinascimento/helios-web. They are copied rather than
bundled because the app is plain static files; `helios.html` maps the bare imports `helios-web` and
`helios-network` to these files with an import map.

To update: `npm pack helios-web@X helios-network@Y`, unpack, copy `dist/` as above.
