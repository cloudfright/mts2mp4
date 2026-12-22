# AVCHD to MP4 prototype

A standalone Blazor WebAssembly app for selecting `.MTS`/`.M2TS` clips from an AVCHD folder, previewing them, and saving selected clips as MP4. Processing stays in the browser: Blazor supplies the UI, and bundled JavaScript uses Mediabunny and browser media APIs. No footage is uploaded.

## Use

The app can be hosted as static files over HTTPS, including on Azure Static Web Apps or Azure Storage static website hosting with HTTPS. Users do not need to install .NET, Node.js, FFmpeg, or another application. Internet access is needed to load the site; footage is processed on the device, not uploaded to the app's host.

On an iPad, open the site in Safari or Chrome, choose an AVCHD folder or individual clip files, select clips, and choose **Photos / Files** before converting. For each completed export, tap **Share / Save to Photos**, then choose **Save Video** if the iPad offers it. Alternatively, use **Download** and save through Files. Check that the video is actually saved and playable before removing the temporary copy. Dismissing the share sheet does not prove that a video was saved.

For interlaced clips that show green previews or play black on the iPad, choose **Photos / Files** and enable **iPad compatibility (slower)** before selecting files. This uses a software thumbnail and deinterlaces and re-encodes all selected videos as H.264 with stereo AAC audio. Compatibility exports include only video and audio: subtitles, including PGS, and other tracks are omitted. It can take a long time and may use substantial battery and storage. Switching the option after selecting files changes conversion but does not regenerate their previews.

On desktop Chrome or Edge, **Desktop folder** writes directly to a chosen folder. **Photos / Files** instead prepares copies in browser storage, then offers sharing or downloads. **Download all** requests a separate download for each completed export; allow multiple downloads if prompted and verify the saved files. Temporary copies survive a page reload when browser storage is retained; use **Remove temporary copy** or **Delete all temp copies** to free space, including after interrupted conversions. Bulk deletion requires confirmation and includes incomplete copies. Clearing browser data or browser storage eviction can delete these copies. Downloaded or shared files are not removed by these actions.

The app cannot simply be opened as an HTML file: browser storage and directory access require a secure origin (HTTPS or localhost). Static hosting needs no media-processing backend. iPad folder selection requires a supporting browser/OS (iPadOS 18.4 or newer for Safari's directory input); on older versions try **Choose clip files** instead.

## Develop

Install the [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0) and Node.js 26, then:

```sh
npm ci
npm run build
dotnet run
```

The project npm configuration saves newly added dependencies at exact versions and leaves security auditing enabled. `npm ci` installs the versions recorded in the lockfile.

Open the localhost URL printed by `dotnet run`. Choose the folder containing the AVCHD package or its `STREAM` folder, or choose individual clip files. On macOS, if the picker treats the AVCHD package as a single file, choose its parent folder instead. Select clips and click **Convert selected**. Desktop folder mode prompts for a destination.

Clips can be selected while previews are being generated. After the file picker returns, an activity indicator shows which preview is being generated; the progress bar counts processed clips, including any whose previews fail. Progress within a single preview is not measurable, so a large clip may take a while without the count changing. The browser cannot show app progress while the system picker is still opening a selection. Conversion becomes available after preview generation finishes.

The VS Code browser preview may intercept the output-folder picker. If the picker does not appear, open the localhost URL in a standalone Chrome or Edge window and select the source folder again.

For static deployment, run `npm ci`, `npm run build`, and `dotnet publish -c Release`. Deploy the contents of `bin/Release/net10.0/publish/wwwroot` to an HTTPS static host. The generated JavaScript bundle must be built before running or publishing the .NET project.

Pushes to `main` deploy the app to Azure Static Web Apps after CI passes. Set the repository secret `STATIC_WEB_APP_API_TOKEN` to the deployment token for the target Static Web App before using the workflow.

## Tests

CI runs the JavaScript, Blazor component, and browser integration tests on pushes and pull requests. Deployment requires the tests to pass and only runs on pushes to `main`.

Run the fast JavaScript and Blazor component tests with:

```sh
npm test
dotnet test tests/Avchd.ComponentTests/Avchd.ComponentTests.csproj
```

For browser conversion tests, install FFmpeg (including `ffprobe`) and Playwright's Chromium, then run:

```sh
npx playwright install chromium
npm run test:integration
```

The integration tests start the app locally in Chromium and cover clip selection, preview and conversion progress, export recovery, and error handling. They also convert a small synthetic H.264/AC-3 transport stream and inspect and decode the resulting MP4 with FFmpeg. Native picker and sharing behavior is simulated where needed; iPad Photos sharing still requires testing on a device. The fixture contains generated test patterns and audio, not camera footage; it can be regenerated with:

```sh
ffmpeg -f lavfi -i 'testsrc2=size=160x96:rate=15' -f lavfi -i 'sine=frequency=440:sample_rate=48000' -t 2 -c:v libx264 -preset veryfast -pix_fmt yuv420p -g 15 -c:a ac3 -b:a 96k -mpegts_m2ts_mode 1 -f mpegts tests/fixtures/synthetic.mts
```

## Limitations

- The prototype reads individual transport-stream files, not AVCHD playlists or database metadata. Spanned clips are not joined, and camera-specific metadata is not preserved.
- Input is read lazily and output is written to disk rather than intentionally buffered as a whole. Browser storage quotas, free space, share/download implementation, or browser memory limits may prevent large conversions or saving. Temporary files and a saved copy may both occupy space. Clips over 2 GB and the compatibility workflow have not yet been validated on an actual iPad.
- Photos / Files mode normally requests H.264 video and stereo AAC audio; AC-3 audio can be decoded locally and encoded as AAC. Compatible video may be copied rather than transcoded or deinterlaced, so playback in Photos is not guaranteed. The opt-in iPad compatibility mode instead performs software deinterlacing and re-encoding in a worker, with input read from the selected file and output written to temporary browser storage. It requires synchronous file access in a worker and can be very slow; playback and large-file reliability still need device testing. Desktop folder mode normally remuxes compatible streams; copied AC-3 audio may not play in every player.
- When browser decoding fails, thumbnails use a local FFmpeg WebAssembly decoder on the first 8 MiB of each file; some clips may still have no preview. A preview that takes too long is skipped so remaining clips can continue. The decoder adds a roughly 31 MiB download when first needed.
- Keep the page open and the device awake during conversion. Backgrounding or closing the browser can interrupt it; incomplete temporary exports can be removed after reopening the site. Photos or iCloud settings may separately sync a saved video.
- In normal conversion modes, recognized tracks that cannot be retained cause conversion to fail instead of being silently dropped. iPad compatibility mode intentionally excludes subtitle and other non-video/audio tracks. The media parser may not recognize every camera-specific stream. Review the resulting files before removing originals.
- Existing destination names are checked and skipped. Choose a separate output folder and avoid concurrent writes to it: the browser's file API does not provide an atomic create-if-absent operation. Failed conversions can leave an empty or incomplete file.
- Each clip is saved independently. In desktop folder mode, files with duplicate base names in different source folders collide at the destination; later ones are skipped. Temporary Photos / Files exports are kept separately.

## License and dependencies

The project's own code is licensed under the [MIT License](LICENSE). Third-party dependencies retain their own licenses; the project license does not replace them.

The deployed application includes `@ffmpeg/core` (GPL-2.0-or-later), `@ffmpeg/ffmpeg` (MIT), and Mediabunny and its AC-3 and AAC extensions (MPL-2.0, with FFmpeg components under LGPL-2.1). The vendored Bootstrap distribution is MIT-licensed. See the [FFmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) and [Mediabunny](https://github.com/Vanilagy/mediabunny) repositories and the dependency packages for their license and source information. Review applicable redistribution and source-availability obligations before deploying; this summary is not a compliance determination.
