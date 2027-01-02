# Fab OS

A program management tool for makerspaces and learning labs. It shows how every program is doing, why, and what it needs next. Learners, sessions, goals, money, risks, parts and machines sit behind that one view. It runs on Cloudflare's free plan, with no server to look after and no AI model.

**Built by Vijay P**

![Home](public/guide/home.jpg)

**Live demo:** https://fab-os-demo.vjpatz.workers.dev
Made-up data, resets daily. Please don't enter real names or details.
Sign-in details are shown on the login page.

Also ported to Vercel + Supabase (Postgres) for a private team deployment.

## The problem it solves

A small team runs several programs at once: mentorships, school sessions, workshops, internships. The plan is in one sheet, attendance in another, stock in a third, and decisions in chat. Nobody can say which program is in trouble until it is, and every report is written from scratch.

Fab OS keeps those records in one place and works out the status from them.

## What it does

| Area | Highlights |
|---|---|
| Portfolio | Every program with its health and the reasons, a shared timeline, one log of risks and decisions |
| Program | Phases, tasks, linked projects, a weekly update, a status report to print or paste |
| Goals | Enrolment, completion, attendance, learner hours and projects count themselves, and are compared with where they should be by now |
| Money | Budget against expenses. Approved purchase requests count without typing them twice |
| Risks and decisions | An owner and a date on each. Decisions keep who decided, what and why |
| People | Learners across programs, who has gone quiet, mentor load and matching, partners |
| Impact report | People reached, hours, wins, goals and partners for any dates |
| Templates | Five starting plans with dates, and "run it again" for the next cohort |
| Ask | "Which goals are behind?", "Add risk exams clash with sessions for school maker days". A rule-based engine shows a card, and nothing changes until you confirm |
| Resources | Inventory, machines, kits, buying and library, tied to the programs that use them |
| Corrections | Every record can be edited where you see it. Wrong ones can be deleted while nothing depends on them, imports can be undone, and the log keeps the trail |
| Mobile app | Attendance, updates, tasks and scanning. Works offline and sends later |

### Health you can argue with

Each running program starts at 100. Points come off for facts in the records: a late phase, a goal behind pace, an overdue decision, falling attendance, learners gone quiet. The page lists every reason with a link to fix it. The person running a program can raise the alarm, but can't talk the record down. The rules are in [`src/programs.js`](src/programs.js).

## Put it online

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up) and [Node.js](https://nodejs.org) 22 or newer. Open a terminal in this folder.

### 1. Try it on your own computer

```sh
npm install
npm run dev
```

Open http://localhost:8787. It's the demo lab, and nothing is online yet.

### 2. Publish the demo

```sh
npx wrangler login
npm run deploy:demo
```

It asks you to pick a `workers.dev` name the first time. The output shows the address, like `fab-os-demo.YOURNAME.workers.dev`. It holds made-up data, resets every day, and has uploads, people and settings switched off.

### 3. Publish your lab

This is a separate copy with its own empty database.

```sh
npm run deploy:lab
npx wrangler secret put SETUP_CODE --env lab
```

The second command asks for a value. Use a long, random one (at least 12 characters) from a password manager. It proves the lab is yours, and gets you back in if you're ever locked out.

### 4. Turn on email sign-in (do this before adding real data)

People then get a code by email instead of using a password. Cloudflare may ask for a payment card to switch this on, even on the free plan.

1. In the Cloudflare dashboard, open **Workers & Pages**, then **fab-os-lab**, then **Access**, and choose **Enable Access** for **all traffic**.
2. In the policy, list the exact emails of your team. Set the session to about a month.
3. In **Cloudflare One**, open **Access controls**, **Applications**, and copy the **AUD tag**. Your team domain looks like `yourteam.cloudflareaccess.com`.
4. Put both in `wrangler.jsonc`, in the `lab` section, then run `npm run deploy:lab` again:

```jsonc
"ACCESS_TEAM": "yourteam.cloudflareaccess.com",
"ACCESS_AUD": "the long AUD tag"
```

If only one of the two is filled in, Fab OS refuses everyone. That's deliberate.

**Without this step** Fab OS uses its own usernames and passwords, with lockout after wrong tries. That works, but the sign-in page is open to the internet.

### 5. First sign-in

Open your lab's address, name the lab and type the setup code. Then press **New program**, add your people under **Team**, and import your inventory under **Settings**, **Import**. The [user guide](public/guide.html) is also in the app's menu.

## How it's built

- **Backend:** JavaScript on Cloudflare Workers. A small front door checks who is calling. One [Durable Object](src/lab.js) owns the lab.
- **Database:** SQLite inside that Durable Object. Requests run one at a time, each in one transaction, so two people can't take the last servo. Exactly one function may change a stock figure.
- **Front end:** Preact and htm as plain ES modules. No build step, so any file can be edited in place.
- **Spreadsheet import:** the [reader](public/shared/xlsx.js) runs in the browser and has no dependencies.
- **Ask engine** ([`src/ask.js`](src/ask.js)): tidy the words, route by ordered patterns, fill in from live records with typo-tolerant matching. It can only propose. Actions go through the normal API and its permission checks.

### Why these choices

| Choice | Instead of | Because |
|---|---|---|
| Durable Object with SQLite | D1 | D1's free plan allows 50 queries per request. Here queries run next to the code, and a whole request is one transaction |
| Rules | A language model | Lab commands are a small, closed set. Rules are free, testable, and never invent a number |
| One runtime dependency | A framework | Less to update and less to trust |

### Free plan use

Measured with 571 items: opening the home page reads about 12,000 database rows, and taking an item writes about 10. The free plan allows 5 million reads and 100,000 writes a day. The demo and the lab share those limits when they're in the same Cloudflare account, so heavy traffic on a public demo can slow or stop the lab. Take the demo down, or use another account for it, if that matters.

### Security

Signed email sign-in checked by the app itself, or scrypt passwords with lockout and hashed session tokens. `Secure` `HttpOnly` `SameSite=Strict` cookies, origin checks, a strict content security policy with no outside addresses, role checks on the server for every call, file type checks by content, formula-safe exports, and an activity log chained by hash. It hasn't had an independent security review, so don't store anything that would badly hurt someone if it leaked.

## Tests

```sh
pip install pytest
npm test
node --test test/access.test.mjs
```

The suite runs the app on Cloudflare's real runtime, on your computer. It covers program health, goals, budgets, who may see what, races for the last item, double sends, permissions, uploads, forged sign-ins, restore, and about 60 sentences for the Ask engine.

## Layout

```
src/              backend, one file per area
public/           desktop app        public/m       mobile app
public/shared     code both share    public/guide   guide pictures
test/             end-to-end tests   licenses/      open-source code used
wrangler.jsonc    demo and lab settings
```

## Licence

Copyright (C) 2026 Vijay P. Licensed under the [GNU Affero General Public License, version 3](LICENSE). You may use, change and share it, also commercially. If you share a changed version, or let people use one over a network, you must offer them its source code under the same licence. Set `SOURCE_URL` in `wrangler.jsonc` to your repository and the app shows the link.

Parts made by others keep their own licences, listed in [`licenses/`](licenses/README.txt).

Never commit backups, spreadsheets or `.dev.vars`. `.gitignore` leaves them out.
