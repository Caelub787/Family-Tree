# Our Family Archive

A website to keep all of Nana's old photos, letters, newspaper clippings and records in one place, with a family tree anyone can click through.

## What it does

* **Family tree.** Click anyone on the tree to see their dates, their family, and every photo or document they show up in.
* **Uploads.** Drag in scans and photos (JPG, PNG, TIFF, iPhone HEIC photos, PDF, text files, even audio and video). You can drop in up to 200 at once and tag who is in them.
* **The AI reads everything.** Claude looks at each upload, types out the handwriting, guesses the date and place, and picks out family members it sees mentioned. People it is sure about get linked for you. Anyone else shows up as a suggestion you can link with one click.
* **Find records online.** On any person's page there's a "Find records online with AI" button. It searches the web (graves, obituaries, old newspapers, census, immigration and military records) and saves possible matches on that person's page. You decide which ones to keep.
* **Ask the AI.** A chat page where you can ask things like "What do we know about Great Grandpa's parents?" It reads the whole archive and can search the web too.
* **Privacy.** Anyone marked as still living only shows up as a name to visitors. Any document can be marked private so only family editors see it. The AI will not go looking for living people online.
* **Bring in an existing tree.** If someone already has a tree on Ancestry, FamilySearch or MyHeritage, export it as a GEDCOM file and import it from Settings. You can export one too.
* **Backups.** Settings has a button that downloads everything (database and every file) as one zip.

## Who can do what

* **Anyone with the link** can look at the tree, people and documents (except private ones).
* **Family editors** sign in with the edit password. They can upload, edit, link people, and use the AI.
* If you'd rather the whole site be private, set a `SITE_PASSWORD` and visitors will need that to look at anything.

## Putting it online with Render

You need three things:

1. This GitHub repo.
2. A Render account at render.com.
3. A Claude API key. Sign in at console.anthropic.com, add some credit under Billing, then make a key under API Keys. While you're in there, check that web search is turned on in the organization settings, since the "find records online" part needs it.

Then:

1. In Render, click **New** then **Blueprint**.
2. Connect your GitHub and pick the `family-tree` repo and the branch with this code.
3. Render reads the `render.yaml` file and asks you for two things:
   * `EDIT_PASSWORD`: the password family editors will use. Make it something decent and only give it to people you trust to change things.
   * `ANTHROPIC_API_KEY`: the Claude key from above.
4. Click **Apply**. The first build takes a few minutes. When it's done, Render gives you a link like `https://family-archive-abcd.onrender.com`.
5. Open the link, click **Family sign in**, type the edit password, and add Nana (or whoever you want in the middle of the tree) as the first person. Or import a GEDCOM file from Settings.

Want your own web address like `ourfamily.com`? Buy the name anywhere and add it in Render under your site's **Settings > Custom Domains**.

### What it costs

* **Render:** the Starter plan is about $7 a month, plus about $2.50 a month for the 10 GB disk. The free plan won't work because it can't keep files, so everything would disappear on every restart. If the disk fills up you can make it bigger in Render.
* **Claude:** you only pay for what you use. Rough guide:
  * Reading one document: a few cents (more for long PDFs).
  * Searching online for one person: usually somewhere from 50 cents to a couple dollars, since it runs a lot of searches.
  * A question in the chat: a few cents, more if it searches the web.

  You can set a monthly spending limit in the Claude Console so there are no surprises.

The AI uses Claude Opus 5.5. If Claude ever declines a request, the site automatically retries it with a backup model, so you shouldn't see those errors.

## Tips for scanning

* Scan at 300 dpi or more, 600 for small photos. A phone photo is fine if the paper is flat and the light is even.
* If there's writing on the back of a photo, scan the back too. It often has names and dates on it.
* Upload a batch for one person at a time and put their name in the "Who is in them" box so everything gets tagged right away.
* Leave "Have the AI read them" checked. It fills in titles, dates and transcriptions for you, and you can fix anything it gets wrong.

## Backups

Go to **Settings > Download full backup** every so often and keep the zip somewhere safe like a USB drive or Google Drive. The zip has a short note inside explaining what's in it. Render also takes its own daily snapshot of the disk.

## Settings you can change

Change these in Render under your site's **Environment** tab. The site restarts on its own after you save.

| Setting | What it does |
| --- | --- |
| `EDIT_PASSWORD` | Password for family editors. Changing it signs everyone out. |
| `SITE_PASSWORD` | Optional. If set, people need it just to look at the site. |
| `ANTHROPIC_API_KEY` | Your Claude key. Leave it out and the site works fine, just without the AI. |
| `ASSISTANT_FOR_VISITORS` | Set to `true` to let visitors (not just editors) use the Ask the AI page. Off by default since it costs money. |
| `VISITOR_CHAT_DAILY_LIMIT` | How many questions visitors can ask per day in total, if the above is on. Default 25. |
| `CLAUDE_MODEL` | Which Claude model to use. Default `claude-opus-5-5`. |
| `MAX_UPLOAD_MB` | Biggest file allowed, in MB. Default 100. |

## Running it on your own computer

Install Node.js 22, then in this folder:

```
npm install
EDIT_PASSWORD=pickone ANTHROPIC_API_KEY=your_key npm start
```

Open http://localhost:3000. Everything gets saved in a `data` folder next to the code.
