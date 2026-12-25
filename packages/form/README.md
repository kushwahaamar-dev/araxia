# @araxia/form

The carbon form look, shared by the approval page (`packages/gate`) and the site.

- `form.css`: colour variables (light and dark), the sheet stack, boxes that hold fields, carbon-struck entries, the thumb-zone button bar.
- `fonts/`: Libre Franklin (variable, Latin) and Courier Prime 400/700, both SIL Open Font License. Licence texts sit beside them.
- `formStyles()` returns the CSS. `fontFaces()` returns `@font-face` rules with the fonts inlined as base64. `formCss()` returns both.

Classes: `.stack` holds `.sheet` elements (`.sheet-canary`, `.sheet-pink`, `.sheet-gold` for the copies; add `.lift` to the stack to lift the top sheet). A `.box` has a `.label` and a `.value`; add `.loud` or `.quiet`. `.carbon` makes entries look struck through carbon. `.bar` with `.btn.yes` and `.btn.no` is the bottom button row.

Colour variables to reuse: `--desk --ink --print --line --carbon --refuse --good --white --canary --pink --gold`.
