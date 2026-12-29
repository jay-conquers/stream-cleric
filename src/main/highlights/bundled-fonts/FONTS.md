# Bundled thumbnail fonts — licence audit

Every font below ships as a real file beside its licence file and is verified
free to redistribute from the licence file itself. The source is the Google
Fonts GitHub repository (`github.com/google/fonts`), fetched from the font's
own directory. No font is shipped on a guess.

The app ships this folder through `electron-builder.yml` (`extraResources` →
`resources/bundled-fonts`). In development it resolves from this source folder.

| Font | File | Source URL | Licence | Licence file | SHA-256 |
| --- | --- | --- | --- | --- | --- |
| Anton | `Anton-Regular.ttf` | <https://raw.githubusercontent.com/google/fonts/main/ofl/anton/Anton-Regular.ttf> | SIL OFL 1.1 | `Anton-OFL.txt` | `a4ba3a92350ebb031da0cb47630ac49eb265082ca1bc0450442f4a83ab947cab` |
| Archivo Black | `ArchivoBlack-Regular.ttf` | <https://raw.githubusercontent.com/google/fonts/main/ofl/archivoblack/ArchivoBlack-Regular.ttf> | SIL OFL 1.1 | `ArchivoBlack-OFL.txt` | `dd9a89a019b4849f66ab75455fe7bdf931311042cbb0f0f97acc061539703180` |
| Bebas Neue | `BebasNeue-Regular.ttf` | <https://raw.githubusercontent.com/google/fonts/main/ofl/bebasneue/BebasNeue-Regular.ttf> | SIL OFL 1.1 | `BebasNeue-OFL.txt` | `08e4623805102d819f58601e46e345648846075e363b2ceb23313c2d1c83ec73` |
| Bangers | `Bangers-Regular.ttf` | <https://raw.githubusercontent.com/google/fonts/main/ofl/bangers/Bangers-Regular.ttf> | SIL OFL 1.1 | `Bangers-OFL.txt` | `4160a7311de9342674cce9160cde9fcbb30f48190397d86ff1b70b455af65824` |
| Montserrat ExtraBold | `Montserrat[wght].ttf` | <https://raw.githubusercontent.com/google/fonts/main/ofl/montserrat/Montserrat%5Bwght%5D.ttf> | SIL OFL 1.1 | `Montserrat-OFL.txt` | `0f7b311b2f3279e4eef9b2f968bcdbab6e28f4daeb1f049f4f278a902bcd82f7` |
| Press Start 2P | `PressStart2P-Regular.ttf` | <https://raw.githubusercontent.com/google/fonts/main/ofl/pressstart2p/PressStart2P-Regular.ttf> | SIL OFL 1.1 | `PressStart2P-OFL.txt` | `034c77f1f05ec89421e4a63f0e3a4ca1ecf852cc6d2bf611f126f275728e017d` |

## Notes

- **Bangers:** the brief expected Apache-2.0, but the licence file in the
  font's Google Fonts directory is the SIL Open Font License 1.1
  (`Bangers-OFL.txt`). The actual licence file wins; the font is kept under
  OFL.
- **Montserrat:** Google Fonts now distributes the variable family
  (`Montserrat[wght].ttf`). The overlay registers the face at weight 800, which
  selects the ExtraBold instance; no static file is needed.
- **Noto Sans** (the legacy thumbnail font) remains embedded in
  `src/main/highlights/thumbnail-font.ts` with its OFL file at
  `src/main/highlights/fonts/OFL.txt`. It is not part of this starter set.
