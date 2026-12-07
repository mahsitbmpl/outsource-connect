# OutSource Connect: update 6.2 (speed only)

Time needed: about 15 minutes. **No duty, billing or attendance rule has changed.** The December parallel run figures are not affected.
This update includes new console **and** kiosk files (step 6).

## Why it was slow, in short
- **Tablet:** the code was not the main cause. The blink check was: the tablet looks at the face only a few times a second, and a blink is shorter than that, so blinks were often missed. On top of that, every match was checked twice and the tablet looked for faces only twice a second while waiting.
- **Web console:** each trip to Google costs 1–2 seconds before our code even starts. The Speed check does not show this part. The console made too many trips one after another, and photos saved during the punch rush made your saves wait.
- **Splitting the Apps Script code into several .gs files would not help.** Google joins all files into one program before every run.

## What changed

### 1. Tablet (kiosk version 3.2.0)
- **The first picture of a face is used at once**; before, it was thrown away.
- **A very clear match punches on the first look.** Only a borderline match is checked a second time.
- **Looks for a face 5 times a second** while waiting (was twice a second).
- **New live-face check** (only if you switch it on again):
  - The tablet first recognises the person, then waits only for the live-face check, so it reacts faster.
  - It learns each person's own eye size (small eyes and glasses work).
  - A blink caught in **one** picture is enough, and so is a small natural head turn.
  - At the end, one last look confirms it is still the same person.
- **Tablet page → Health of the face app** now shows **Face to punch: x.x s on average**, the number of punches, and whether the live-face check is on.
- New setting **faceStrongGap** (default 0.08): how clear a match must be to punch on the first look. Set 0 to always look twice.

In the automated test with a simulated person: a clear match punched in the first round; with the live-face check on, it punched about 0.6 s after one quick blink.

**Your decision:** keep **livenessEnabled = false** for December, as tested. Every punch still saves a photo, so proxy punching can be checked on the Punches page. You can try **true** again later with the new check.

### 2. Web console
- **Sign-in is one trip to Google instead of three.** The start-up data and the dashboard come back with the sign-in.
- **The page on screen always comes first.** Other pages load quietly **after** it, in small groups sent side by side, and never hold it up.
- **More pages are loaded in advance**, with exactly the filters each page uses: Duties (yesterday–today), Month-end pack, Exceptions with their duty details, Punches, Unrecognised faces, Tablet, Penalties and deductions.
- **Remembered pages stay after your session expires.** They are cleared when you press **Sign out**, or when a different user signs in on that computer. On a shared PC, always use Sign out.
- **After a save, only the pages that save can change wait for fresh data.** Before, every page waited up to 2.5 seconds after any save.
- **Refresh buttons** (Tablet, Month-end pack) always fetch fresh data.
- **App files stay on your computer**, so the console opens without downloading them again. When a new version is uploaded, a small bar says **"A new version is ready – Reload"**.
- The Month-end and System-health pages load their code only when opened.
- New setting **showParallelRun**: set it to **false** after December to hide **Parallel run check** from the menu. Compare & what-if stays; it costs nothing until opened.

In the automated test with Google slowed to 1.5 s per trip:
- sign-in to dashboard took one trip (about 1.8 s);
- every other page opened in **0.04–0.1 s**.

### 3. Server
- **Punch photos are saved to Drive before the system is locked**, so your saves no longer wait behind the tablet at shift change.
- **A new punch no longer makes the server forget every remembered answer.** Only pages showing raw punches (Dashboard, Punches, Unrecognised faces) are worked out again. Duties and Exceptions change when the 5-minute job processes the punches.
- **After each 5-minute run, the server prepares again the pages people opened in the last 2 hours**, so the next click is answered from memory.
  - This uses at most 8 seconds per run.
  - It is skipped once today's automatic run time passes half of Google's daily allowance. You can see this under System health → "Automatic run time today".

## Steps

1. **Server:** paste the new `apps-script\dist\Code.gs` into Apps Script and save.
2. Reload the Sheet and run **OutSource Connect → 1. Run setup** (adds the two new settings).
3. **Deploy → Manage deployments → pencil → New version → Deploy.**
4. **GitHub:** upload all files (console and kiosk folders included). Your `config.js` files are not in the zip.
5. **Console:** press **Ctrl+F5** once. On phones, close and reopen the browser tab.
6. **Tablet:**
   - Close the kiosk from Recents and open it again, twice if needed.
   - The waiting screen shows **v3.2.0**, and the console Tablet page shows app version 3.2.0.
   - The setup code is **not** needed again.
7. **Check after 20–30 punches:**
   - Open the console **Tablet** page and look at **Health of the face app**.
   - Recognition should be under about 300 ms, and Face to punch about 1 s or less.
   - If not, send me that whole line.

## If a face is still often not taken
- Look at **Unrecognised faces**. The **Closest match** column shows the distance. If the right person's distance is often 0.45–0.50, enrol that person again on the tablet, in the evening light.
- Do **not** raise faceMatchThreshold above 0.50 without asking. Higher values risk matching the wrong person.
- Light should fall **on** the face, not from a window behind the person.
