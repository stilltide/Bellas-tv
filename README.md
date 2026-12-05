# Bellas TV – phone app

Add and remove films and series from **My List** on the Bellas TV app for Samsung TV.
My List is your TMDB watchlist, so changes here show up on the TV within a minute.

Open it on your phone: https://stilltide.github.io/Bellas-tv/
Then add it to your home screen (Chrome menu → *Add to Home screen*).

On first use, paste your TMDB **API Read Access Token** (the long one; it is saved only on your
phone, never in this repository) and sign in with TMDB.

- **My List** = your TMDB watchlist
- **Seen** = a private TMDB list called "Bellas TV – sett" (episode progress is kept in each
  series' note). Please don't edit that list by hand.
- **Scores** = your TMDB ratings
- **Notifications** for new episodes/seasons: open Settings → *Turn on notifications*. Background
  checks need Chrome on Android with the app added to the home screen; Chrome decides how often
  they run (usually about once a day).

Files: `index.html` (the app), `sw.js` (background checks), `tmdbsync.js` (sync logic shared with
the TV app).

This product uses the TMDB API but is not endorsed or certified by TMDB.
