# OutSource Connect: update 6.4 (wrong "already enrolled" messages, remove face, look-alikes)

Time needed: about 15 minutes. **No duty, billing or attendance rule has changed.**
**Everyone already enrolled stays enrolled.** Nobody has to come again because of this update.

## What was wrong, and what is fixed

| Problem | Cause | Now |
|---|---|---|
| "This face is already enrolled" for a different person (HK027 and PCA016, HK026 and PCA033) | One similar picture among about 1,500 comparisons was enough to block. There was no way to continue. | Blocked only when **at least 3 of the 5 pictures match clearly**. If the faces are only a little alike, the tablet shows **both photos** and you decide: **Different person, save** or **Same person, do not save**. |
| No way to delete a face in the app | It could only be done in the Sheet by hand, and the tablet did not hear about it | **Staff → the person → Remove face** (Admin and Ops manager, reason required). The tablet forgets the face in about 15 seconds. |
| Two people who look alike, at punch time | The tablet said "Not recognised", or could take the wrong one | When it cannot decide, it shows **both names and photos** and the person taps their own. The punch is marked **Check photo** on the Punches page. |
| Calling staff again if a better face model is used one day | Only one photo was kept | The **5 enrollment pictures** are now kept privately in your Drive (for new enrollments). |
| Staff page still showed "Active" after you deleted the faces in the Sheet | The status is stored separately | Setup corrects it now, and the nightly clean-up checks it every day. |

## Steps (server first, then the tablet)

1. **Server:** paste the new `apps-script\dist\Code.gs` into Apps Script and save.
2. Reload the Sheet and run **OutSource Connect → 1. Run setup**. It adds one column and corrects the face status of people whose face was deleted by hand.
3. **Deploy → Manage deployments → pencil → New version → Deploy.**
4. **GitHub:** upload all files (console and kiosk folders included). Your `config.js` files are not in the zip.
5. **Console:** press **Ctrl+F5** once.
6. **Tablet:** console → **Tablet → Restart tablet app**, twice if needed, until the clock screen shows **v3.4.0**. No setup code is needed.

## Check it (3 minutes)

1. Console → **Staff**: the people enrolled again in the last days show the face status **Active**, all others **Not enrolled**.
2. On the tablet, one already enrolled person punches normally.
3. Enroll one of the people who got the wrong message (for example HK026 or HK027). Either it saves normally, or the two photos appear. If you see two different people, tap **Different person, save**.

## For the Ops manager

- **"Compare the two photos":** look at the person, not only at the photo. Different people: **Different person, save**. Same person: **Same person, do not save**, and tell the Admin, because one person is then in the list under two names.
- **Red screen "This face is already enrolled":** usually the wrong person is standing there, or the wrong name was chosen. If they really are two people, for example twins, the Admin opens the person under **Staff → Allow look-alike** and enters the other Employee ID. Then enroll again.
- **Wrong face saved under a name:** **Staff → the person → Remove face**, then enroll the right person.
- **Never delete faces in the Sheet by hand any more.** Use the button.
- **Once a day:** console → **Punches → Name chosen: check photo** (shown only if there are any). Compare the photo with the name.
- **Staff who are not enrolled yet should not stand in front of the tablet to punch.** The tablet knows only enrolled faces, so it could take them for somebody similar. They use the paper register.

## What this can and cannot do

- A wrong block can no longer stop you: you can always compare and save, or the Admin can allow it.
- Look-alikes will still happen sometimes. That is normal for face recognition, also with a server in the hospital, because the tablet does the comparing. The new screens handle those cases without calling anybody again.
- Light matters most. Put the tablet so that light falls on the face, with no window or lamp behind the person.

## What was tested

171 automated tests and 12 browser test runs. The new ones replay the case from 30 December with simulated faces: look-alike saved after comparing, the same person under a second name refused, name chosen at punch time, face removed, twins allowed, and faces enrolled with 6.3 still working after the update. **How often your staff see the comparison screen can only be seen on your tablet.**
