# OutSource Connect: update 6.3 (enrollment on the tablet, no more stuck app, photos separate)

Time needed: about 20 minutes. **No duty, billing or attendance rule has changed.**
If you have not installed 6.2 yet, install this one directly. It contains everything from 6.2.

## What was wrong, and what is fixed

| Problem | Cause | Now |
|---|---|---|
| ABC was enrolled, XYZ came next, and the tablet showed "ABC IN" | ABC was still standing there after the enrollment, so the tablet recorded a real IN for ABC. | After enrolling, that person **cannot punch for 60 seconds, and not before stepping away**. The tablet says "Done. Please step away". |
| One person's face saved under another name | If someone else came closer during the 5 pictures, the tablet could take that face. | It waits when **two people** are close, starts again when **another face** steps in, and shows the **photo and name to confirm** before saving. |
| Enrolling took 1–2 minutes per person | Waiting for Google at every step, and walking between console and tablet | Everything happens **on the tablet**. Saving is instant and the upload runs in the background. |
| The app stopped, mostly at night, until it was reopened | The face loop waited for Google during an enrollment. One answer that never came also blocked all later uploads. | Nothing on the tablet waits for the internet any more. Every request has a time limit. |
| You had to give out the Android PIN to restart the app | There was no other way to restart | **Restart tablet app** button in the console, and a tablet menu with its own **kiosk PIN** |
| Photos slowed things down | Each punch carried its photo, and all faces were downloaded again after every enrollment | The punch goes **alone and first**; photos follow later. The tablet downloads **only what changed**. Face photos moved from the Sheet to Drive. |

Also new: at shift change, the next person is served **while the previous result is still on the screen**.

## Steps (server first, then the tablet)

1. **Server:** paste the new `apps-script\dist\Code.gs` into Apps Script and save.
2. Reload the Sheet and run **OutSource Connect → 1. Run setup** (adds one tab and one column).
3. **Deploy → Manage deployments → pencil → New version → Deploy.**
4. **GitHub:** upload all files (console and kiosk folders included). There is one new kiosk file, `kiosk/js/station.js`. Your `config.js` files are not in the zip.
5. **Console:** press **Ctrl+F5** once.
6. **Tablet:** close the kiosk from Recents and open it again, twice if needed, until the small line on the clock screen shows **v3.3.0**. The setup code is **not** needed again. From now on, new versions install themselves when nobody is in front of the tablet.
7. **Kiosk PIN:** console → **Tablet → Set kiosk PIN** (4 to 8 digits, different from the Android PIN). Give it to the Ops manager. It works on the tablet about 15 seconds later.
8. **Android PIN:** if you have given it to several people, change it now.

## Enrolling all staff (for the Ops manager)

1. On the clock screen, **hold the top-left corner for a second** (small ≡ sign). Enter the kiosk PIN, then tap **Enroll faces**.
2. Tap the person's name. The list shows everyone not enrolled yet; you can filter by department or type a name or ID.
3. The person stands in front, without cap or mask, and looks at the camera. **Everyone else waits 2 metres away.** The 5 pictures take a few seconds.
4. **Compare the photo with the name.** Then tap **Yes, save**.
5. Tap **Next: …** for the following person, or **Choose another person**.
6. Tap **Finish** at the end. Punching stops while the menu is open, so do not enroll during the 08:00 and 20:00 rush. A forgotten menu closes by itself after a few minutes.

Good to know:
- The person can punch about one minute after enrolling, once they have stepped away. Enrolling is **not** attendance.
- "Saved · uploading" in the list is normal. It also works without internet.
- "This face is already enrolled" in red: check who is standing in front of the tablet. If the name shown is the wrong one, open that person in the list and choose **Enroll again**.
- New joiners must first be added in the console (**Staff → Add staff**). They appear on the tablet within about 15 seconds.

## Check the people enrolled earlier (do this once, before 1 January)

Console → **Tablet → Check enrolled faces**. It lists:
- **Faces that are too alike:** often one person saved under two names. Compare the two photos and enroll the right person again.
- **Pictures of one person that differ:** enroll that person again.
- **Punches right after enrolling:** the accidental INs. Correct or ignore them on the Exceptions page.

This check compares faces with each other. It cannot know that a photo belongs to another **name** if that person is enrolled only once. So also look through the photos once: on the tablet, open **Enroll faces → Everyone** and tap a person to see the photo, or use the Staff page.

## If something goes wrong on the tablet

1. **Slow or not recognising:** open the tablet menu → **Camera check**. It shows light, distance, sharpness, the closest person and the speed.
2. **App looks stuck:** console → **Tablet → Restart tablet app** (works within about 15 seconds while the app is open and online), or tablet menu → **Restart app**.
3. **The tablet shows as Silent and the restart does nothing:** the app is closed or there is no Wi-Fi. Someone must open it at the tablet.
4. Send me the line **Self-repairs … last restart** from the Tablet page.

## What was tested

162 automated tests and 11 browser test runs. The new ones enroll people while the server needs 9 seconds per answer, without internet, with two people in front, and with another person stepping in halfway. Finding, photographing and recognising a face was also tried with the real face models on one test picture. **Speed and accuracy with your staff and your evening light can only be seen on your tablet**, so please enroll 3 or 4 people first and let them punch before you start with everybody.
