# Leonida Companion

Interactive map of Leonida from GTA VI with progress tracking. It runs in the browser and as an offline Android app.

![Map with categories and progress](docs/screenshot.png)

- 18,000+ collectibles, activities, shops and vehicle spawns, plus 6,500 buildings
- Tick off what you have done, or import your progress from a decrypted PS5 save
- Progress stays on your device: no account, no server, no tracking
- English and Polish

**Web:** https://thebiggestmatrix.github.io/leonidacompanion/

**Android 8.0+:** download `leonida-companion.apk` from the [latest release](https://github.com/thebiggestmatrix/leonidacompanion/releases/latest). The app contains the whole map, so it is about 370 MB. Only photos of buildings load from the internet.

## Android updates

When the app starts, it checks this repository for a newer release and downloads it in the background on Wi-Fi. Once the download is ready, it asks before installing. You can also check at any time in **Settings > App updates**. Android may ask you to allow installs from this app the first time. Google Play Protect may also warn that it does not know the developer; choose **More details > Install anyway** to continue. Updates only install if they are signed with the same key as the app you already have.

## Development

Needs Node.js 22+ and Python 3.

```sh
npm ci
npx playwright install chromium
npm start        # http://localhost:8080
npm test         # logic and browser tests
npm run update-data   # refresh markers, icons and screenshots from GTAVIMap
```

There is no bundler: the site is plain HTML, CSS and JavaScript modules. Every push to `main` runs the tests and deploys the site to GitHub Pages.

To build a debug APK on Windows, install Android Studio, set `JAVA_HOME` to JDK 21 or newer and run `npm run android`.

## Releasing

One-time setup:

1. In **Settings > Pages**, set the source to **GitHub Actions**.
2. Create a signing key outside the repository and back it up. If you lose it, installed apps can no longer update.

   ```sh
   keytool -genkeypair -keystore leonida.jks -alias leonida -keyalg RSA -keysize 4096 -validity 10000
   ```

3. In **Settings > Secrets and variables > Actions**, add `KEYSTORE_PASSWORD` and `KEYSTORE_BASE64` (the output of `base64 -w0 leonida.jks`).

Publish the first release with `git tag v1.0.0 && git push origin v1.0.0`. For each later one:

```sh
npm version minor
git push --follow-tags
```

This builds a signed APK and publishes it as a GitHub release, where installed apps find it.

## Credits and license

The code is under the [MIT License](LICENSE). It does not cover the data and images:

- **Map tiles and buildings:** "GTA VI Map Tiles (CC BY 4.0)" and "GTA VI Landmarks Data (CC BY 4.0)" from https://map.gtadb.org, unchanged, under [CC BY 4.0](data/LICENSE-DATA.txt).
- **Collectibles, icons, screenshots, checklists and save mappings:** [GTAVIMap](https://jeanropke.github.io/GTAVIMap/) by jeanropke. "You may reuse the data collected by GTAVIMap, subject to the rights of the game's owners."
- **Libraries:** [Leaflet](vendor/leaflet/LICENSE), [Geist](vendor/fonts/LICENSE-Geist.txt), [Phosphor Icons](vendor/phosphor/LICENSE), Capacitor.

This is an unofficial fan project, not affiliated with Rockstar Games or Take-Two Interactive. Grand Theft Auto and all game content belong to their owners.
