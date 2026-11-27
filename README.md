# Glass Finch PNG

A lossless, dependency-free PNG recompressor for 8-bit RGBA screenshots. It tries exact colour representations and PNG row predictors, then retains the smallest valid encoding it finds. It preserves all four channels, including colour samples where alpha is zero.

Run with Node.js 22:

```sh
MAKEFUN_INPUT_DIR=./inputs MAKEFUN_OUTPUT_DIR=./outputs node main.ts
```

Input and output use an `iNNN/image.png` layout. In the grading environment the defaults are `/input` and `/output`. The implementation uses only Node built-ins and does not fetch dependencies or use network, time, or random inputs. See [the contest brief](https://make.fun/bounty/png-squeeze-01-run-20261127) for the format and scoring rules.
