# test/vendor

Third-party files used only by the end-to-end tests (`npm run e2e`). Not loaded by the app.

## guacamole-keyboard-1.5.5.js

- Source: https://github.com/apache/guacamole-client (official Apache repository)
- Tag: `1.5.5` (same version as the Guacamole server in use)
- Path in the repository: `guacamole-common-js/src/main/webapp/modules/Keyboard.js`
- SHA-256: `5d4a69bb1c5fd85e724de1c734efd40478c9ca410d69b37cba289a04edf8efd8`
- License: Apache License 2.0 (the license header is kept at the top of the file)

The file is a byte-for-byte copy, so its SHA-256 matches the official file. Do not edit it.
Check it with:

```
shasum -a 256 test/vendor/guacamole-keyboard-1.5.5.js
```

The npm package `guacamole-common-js` is a third-party repackaging and is not used.
