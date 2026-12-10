const {FusesPlugin} = require('@electron-forge/plugin-fuses');
const {FuseV1Options, FuseVersion} = require('@electron/fuses');
const {addChecksums} = require('./tools/release-checksums');

module.exports = {
  packagerConfig: {
    icon: 'ext/img/guacamole.icns',
    // Required by the OnlyLoadAppFromAsar / asar integrity fuses below.
    asar: true,
    // Replaces Forge's default ignore list ([/^\/out\//]), so out/ is listed
    // again here. Packager still adds its own defaults (.git, package-lock…)
    // and prunes devDependencies. Check a build with tools/check-package.js.
    ignore: [
      /^\/out($|\/)/,
      /^\/docs($|\/)/,
      /^\/\.gitignore$/,
      /^\/client_id\.json$/,
      /^\/forge\.config\.js$/,
      /^\/test($|\/)/,
      /^\/test-artifacts($|\/)/,
      /^\/\.claude($|\/)/,
      /^\/CLAUDE\.local\.md$/,
      /^\/PLAN-.*\.md$/,
      /^\/tools($|\/)/,
    ],
  },
  publishers: [
    {
      name: '@electron-forge/publisher-github',
      config: {
        repository: {
          owner: 'emin100',
          name: 'guacamole-client',
        },
        prerelease: false,
        draft: false,
        generateReleaseNotes: true,
      },
    },
  ],
  makers: [
    {name: '@electron-forge/maker-squirrel'},
    {name: '@electron-forge/maker-zip', platforms: ['darwin']},
    {name: '@electron-forge/maker-deb', config: {}},
    {name: '@electron-forge/maker-rpm', config: {}},
  ],
  hooks: {
    // SHA256SUMS for the .zip outputs, uploaded with them; tools/install.sh
    // refuses a zip that is not listed there or does not match.
    postMake: async (_forgeConfig, makeResults) => addChecksums(makeResults),
  },
  plugins: [
    // Electron fuses are flipped in the packaged binary at package time.
    new FusesPlugin({
      version: FuseVersion.V1,
      // The binary cannot be started as plain Node (ELECTRON_RUN_AS_NODE).
      [FuseV1Options.RunAsNode]: false,
      // NODE_OPTIONS / --inspect cannot inject code or open a debugger.
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      // Cookies on disk are encrypted (macOS: key in the Keychain).
      [FuseV1Options.EnableCookieEncryption]: true,
      // Only app.asar is loaded, and its hash must match the one packager
      // writes into Info.plist (macOS) / the resources (Windows).
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    }),
  ],
};
