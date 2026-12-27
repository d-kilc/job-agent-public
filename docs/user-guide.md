# Job Agent user guide

How the app works and how to use it, in plain language. Start here when you have a question. Each section links to the technical doc behind it, if you want more detail.

**Your app:** <https://duti8vgxqzdxd.cloudfront.net>

## Contents

- [The short version](#the-short-version)
- [Quick answers](#quick-answers)
- [Your routine](#your-routine)
- [How jobs reach your queue](#how-jobs-reach-your-queue)
  - [Where postings come from](#where-postings-come-from)
  - [Why a job was filtered out](#why-a-job-was-filtered-out)
  - [How scoring works](#how-scoring-works)
  - [What gets written](#what-gets-written)
- [Reviewing an application](#reviewing-an-application)
  - [What each button does](#what-each-button-does)
  - [Applying by hand](#applying-by-hand)
  - [When an application needs attention](#when-an-application-needs-attention)
- [Answering questions](#answering-questions)
- [The pages](#the-pages)
  - [Following your progress](#following-your-progress)
- [What each status means](#what-each-status-means)
- [Changing what it looks for](#changing-what-it-looks-for)
- [Updating your profile and companies](#updating-your-profile-and-companies)
- [How it keeps applications truthful](#how-it-keeps-applications-truthful)
- [Costs and limits](#costs-and-limits)
- [Emails you get](#emails-you-get)
- [The runner: automatic submission](#the-runner-automatic-submission)
- [Email tracking](#email-tracking)
- [Your data and privacy](#your-data-and-privacy)
- [When something looks wrong](#when-something-looks-wrong)
- [What's next on the roadmap](#whats-next-on-the-roadmap)
- [Words you'll see](#words-youll-see)

## The short version

Job Agent checks the job boards of companies you chose, picks out the jobs that suit you, and writes a tailored application for each one. You review it, then apply.

| Step                                    | Who does it today           | Where it runs       |
| --------------------------------------- | --------------------------- | ------------------- |
| Find new postings                       | The app, every 6 hours      | AWS                 |
| Filter out poor matches                 | The app                     | AWS                 |
| Score the rest against your profile     | Claude                      | AWS                 |
| Write the resume, cover letter, answers | Claude                      | AWS                 |
| Review, edit and decide                 | **You**                     | The web app         |
| Fill in and send the employer's form    | **You**, with Apply by hand | The employer's site |
| Track what happened                     | **You**, with one click     | The web app         |

Your computer can be off. Everything except your own steps runs in the cloud.

**Nothing is ever sent to an employer without your approval.**

## Quick answers

**Does clicking Approve submit my application?**
No. It marks the application as ready, and today nothing picks it up from there. It stays in your **Review queue** under **Approved, not sent yet** until you send it with [Apply by hand](#applying-by-hand). You don't need to approve first. Approve becomes useful once [the runner](#the-runner-automatic-submission) is set up.

**Where did an application go?**
Open **Applications**. The buttons at the top show how many you have in each status. Click one to see them.

**Which companies does it search?**
Only the ones on your list, currently 167. It doesn't search LinkedIn, Indeed or the wider web. See [Where postings come from](#where-postings-come-from).

**Does it prefer newer postings?**
Yes. Each run works through postings from the most recently posted to the oldest, so the daily budget goes to fresh jobs first. Your review queue is sorted by score, not by date.

**Why is my queue empty, or filling slowly?**
Usually the day's Claude budget has been spent, or few new postings passed your filters. See [When something looks wrong](#when-something-looks-wrong).

**Can I undo Skip?**
No. Skipping is permanent for that posting. The company stays on your list, but postings with the same title at that company are also hidden for 60 days.

**Why did a company stop appearing?**
You may have reached its limit: by default, two applications per company in 30 days. See [Costs and limits](#costs-and-limits).

**Will my edits survive if I click Regenerate?**
No. It rewrites the resume, cover letter and answers from scratch. Regenerate first, then edit.

**Can I edit the resume directly?**
Not in the app. Click Regenerate and say what should change, or correct [your profile](#updating-your-profile-and-companies) if the fact itself is wrong.

**Do my personal projects appear on my resume?**
Only if you allow it. A project marked `inDocuments: false` in your profile stays off resumes and cover letters. It can still be used to answer a form question.

**Does my Mac need to be on?**
No, unless you set up the runner.

**Can I use it on my phone?**
Yes. Every page works on a phone. Applying by hand is easier on a computer, because you copy answers and upload files.

## Your routine

1. Open **Review queue**. The daily email tells you when there's something in it.
2. Look at **Needs attention** first. Those are nearly done but need a decision from you.
3. Open each application, check the fit and read what was written. Edit anything you wouldn't say yourself.
4. Click **Apply by hand**, send the form, then click **I applied: mark as submitted**.
5. **Skip** what you don't want.
6. When you hear back, open the application and record the result, such as **Mark interviewing** or **Mark rejected**.

## How jobs reach your queue

Every 6 hours, the app runs these steps in order:

1. **Find:** read every company's job board and save new postings.
2. **Filter:** drop postings that break one of your rules. This is free.
3. **Score:** Claude rates what's left from 0 to 100.
4. **Write:** jobs at or above your minimum score (55 today) get a resume, answers, and a cover letter if one is asked for.
5. **Check:** the text is compared with your profile. If it passes, the application appears in **Ready to review**. If not, it appears in **Needs attention**.

The most recently posted jobs go first. Anything the app doesn't reach in one run waits for the next. The first time a company is added, all its open postings count as new, so a backlog can take a few days to clear.

_Technical detail: [pipeline.md](pipeline.md)._

### Where postings come from

The app reads public job boards directly from the systems companies use to post jobs. Three are supported:

| System     | Finds jobs | Writes resume | Prepares answers to the form's questions |
| ---------- | ---------- | ------------- | ---------------------------------------- |
| Greenhouse | Yes        | Yes           | Yes                                      |
| Lever      | Yes        | Yes           | Not yet                                  |
| Ashby      | Yes        | Yes           | Not yet                                  |

Companies that use something else, such as Workday, can't be added yet. LinkedIn and Indeed are left out on purpose: they don't allow automation and can ban accounts.

When a posting disappears from a company's board twice in a row, it's marked **Closed**.

### Why a job was filtered out

On the **Jobs** page, choose the status **Filtered out**. Each job lists every rule it broke:

| Rule             | A job is dropped when…                                                         |
| ---------------- | ------------------------------------------------------------------------------ |
| Title            | The title has none of your title phrases, or has a word you exclude            |
| Location         | It isn't remote in a region you accept, or in one of your cities               |
| Type of work     | It's an internship, temporary or contract job                                  |
| Pay              | The posted maximum is below your minimum. Jobs that don't list pay are kept    |
| Visa sponsorship | You need sponsorship and the posting says it isn't offered                     |
| Already handled  | You applied to or skipped the same title at that company in the last 60 days   |
| Company limit    | You've reached your limit of applications to that company for the last 30 days |

If the app got one wrong, click **Write an application** and it's written anyway.

### How scoring works

Claude compares the posting with your profile, your preferences and the notes in **Scoring guidance**. You see a score, a short summary, strengths and gaps.

- **80 or more** is a strong match, shown in green.
- **55 or more** is good enough to write an application. You can [change this number](#changing-what-it-looks-for).
- **Deal-breakers** cap the score at 40, however good the rest looks.

Jobs under your minimum go to **Below threshold** on the Jobs page. You can still have one written from there.

The score is based on your whole profile. If the gaps list something you do have, add it to your profile, ideally with a line about where you used it: a skill that is only listed counts for less. Scores already given don't change.

### What gets written

- **Resume:** a PDF tailored to the job, using only facts from your profile. It's one page, or two if you have over 10 years of experience.
- **Cover letter:** only when the form has a place for one or the posting asks for it.
- **Answers:** responses to the form's questions (Greenhouse only for now). Facts come from your profile and saved answers. Claude drafts open-ended ones, marked **AI draft**.

Cover letters and AI drafts never use colons or em dashes, because those make writing sound like AI. A draft that has one is rewritten. If one still slips through, the application goes to **Needs attention** instead of being ready to approve. The rule doesn't change your own edits, your saved answers or your resume.

Downloaded files are named after you and the job, such as `First_Last_Job_Title.pdf`.

## Reviewing an application

Open any application from the **Review queue**. From top to bottom you'll see:

- **View posting** and **Application form**, which open the employer's site.
- A yellow panel, if something needs you.
- **Fit:** the score out of 100, a short summary below it, then strengths beside gaps. It says "Strong match" from 80, "Good match" from 55 and "Weak match" below that.
- **Job description:** a few lines, with a button for the full text.
- **Resume, cover letter and answers.** You can edit the letter and the answers. Remember to save.
- **Decision:** your buttons. On a phone they stay at the bottom of the screen.
- **Versions:** each time the application was written or edited.

The badge beside each answer says where it came from:

| Badge             | Meaning                                               |
| ----------------- | ----------------------------------------------------- |
| From your profile | A fact such as your name or email                     |
| Answer bank       | An answer you saved earlier                           |
| EEO settings      | Your choice for voluntary equal opportunity questions |
| Attached file     | The resume or cover letter file                       |
| AI draft          | Written by Claude. **Read these closely**             |
| Your edit         | You changed it                                        |
| Needs your answer | Only you can answer. You can't approve until you do   |
| Left blank        | An optional question with nothing to say              |

### What each button does

| Button            | What happens                                                                                                                             | Can you undo it?                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| **Approve**       | Marks this version ready to send and moves it to **Approved, not sent yet**. Nothing is sent unless the runner is set up and switched on | You can still skip it from its application page |
| **Regenerate**    | Rewrites everything using your notes, usually within a few minutes. Uses some of the daily budget                                        | Your edits are replaced                         |
| **Skip**          | Drops the job. It asks you to confirm first                                                                                              | No                                              |
| **Apply by hand** | Opens everything you need to fill in the form yourself                                                                                   | Yes, just close it                              |

On a computer you can press `a` to approve, `s` to skip, `r` to regenerate, and `j` or `k` for the next or previous application.

### Applying by hand

1. Click **Apply by hand** on the review page.
2. Open the form and download the files.
3. Click **Copy** beside each answer and paste it into the form. If your browser blocks copying, the page says so. It also shows the text already selected: press and hold it on a phone, or use your keyboard on a computer.
4. Send the form on the employer's site.
5. Click **I applied: mark as submitted**. This records the application and counts it toward the company's limit.

You can't finish while a question still needs your answer.

**Already clicked Approve?** Open it from **Approved, not sent yet** in your **Review queue**. Apply by hand works the same way there, and the application stays on that list until you click **I applied: mark as submitted**.

If the runner is switched on, it could send an approved application at the same time as you. The page warns you: turn off **Submissions enabled** in Settings first.

### When an application needs attention

The yellow panel says why the application stopped and what to do. These are the reasons you may see:

| Heading                            | What it means                                              | What to do                                                  |
| ---------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------- |
| Some wording needs your check      | A line isn't clearly backed by your profile                | Edit the line, regenerate, or approve it as is if it's true |
| This job couldn't be scored        | Claude didn't return a usable score                        | Regenerate to have it written anyway, or skip it            |
| Claude declined this one           | Claude wouldn't work on the posting                        | Regenerate, or apply on the employer's site                 |
| Writing the documents failed       | The draft was unusable                                     | Regenerate                                                  |
| The PDF couldn't be made           | The text was written but the PDF failed                    | Regenerate                                                  |
| A sensitive question needs you     | The form asks something only you may answer                | Apply on the employer's site, or skip it                    |
| The application form changed       | The form no longer matches what you reviewed (runner only) | Regenerate and review it again                              |
| The form couldn't be filled in     | A field wouldn't take its answer (runner only)             | Check the answers and approve again, or apply by hand       |
| The form asked for a human check   | A captcha wasn't completed in time (runner only)           | Check whether it was sent before trying again               |
| The form asked for an emailed code | The code didn't arrive in time (runner only)               | Check whether it was sent before trying again               |
| The form rejected an answer        | The employer's site reported errors (runner only)          | Fix the answers and approve again                           |
| It may have been sent              | The result was unclear (runner only)                       | Check your email and the employer's site first              |
| The runner hit an error            | Something broke while filling in the form (runner only)    | Follow the steps in the panel                               |
| The runner stopped responding      | It never reported back (runner only)                       | Check whether it was sent before trying again               |
| Held for you to check              | It stopped for a reason the app doesn't recognise          | Look at the timeline on the application page                |

## Answering questions

Some questions are only yours to answer, such as work authorization, sponsorship, legal statements and equal opportunity questions. Claude never guesses these. If you haven't saved an answer, the application waits for you.

There are two ways to answer:

- **On the review page:** the answer applies to that application only.
- **On the Questions page:** the answer is saved and used for the same question on every form from then on. Other applications waiting on it are updated too.

Use the Questions page for facts that never change, such as whether you need sponsorship. Answer on the review page when it depends on the job.

## The pages

| Page             | What it's for                                                                                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard**    | The home page: what you've sent, how far each application got, how often you hear back, and what waits on you. See [Following your progress](#following-your-progress) |
| **Review queue** | Where you'll spend most of your time: applications that are ready, ones that need you, and ones you approved but haven't sent                                          |
| **Questions**    | Form questions waiting for your answer, and the ones you've answered                                                                                                   |
| **Applications** | Every application by status, with how many are in each. Open one to see its history, download files or record a result                                                 |
| **Inbox**        | Job emails that couldn't be matched to an application. Empty until [email tracking](#email-tracking) is set up                                                         |
| **Jobs**         | Every posting found, by status or company, including filtered and low-scoring ones                                                                                     |
| **Settings**     | Pause the app, see today's spending, and change what it looks for                                                                                                      |

### Following your progress

The **Dashboard** opens when you sign in. From top to bottom:

- **Next up:** what's ready to review, on hold, or approved but not sent. It's hidden when there's nothing to do.
- **Four totals:** waiting to hear, interviewing, offers, and ended (rejected or withdrawn).
- **Gone quiet:** applications with no news for 14 days or more, whether you're waiting to hear or interviewing. It lists the five longest and counts the rest. Send a follow-up, or open one and record what you heard. An application leaves the list only when its status changes, so sending a follow-up doesn't clear it. This box is hidden when there are none.
- **Where each one stands:** your applications by company, furthest along first. The line runs from Applied to Interview to Offer and fills in as you progress. A cross marks where one ended.
- **Hearing back:** how many applications got a reply, how many led to an interview, and how long companies usually take. An interview or a rejection counts as a reply. Withdrawing doesn't. Until the first reply, it shows how long ago your oldest application went out.
- **Sent each week:** one square per application for the last eight weeks, in the colors of the totals above. Click a square to open that application.

The dashboard only knows what you record. When you hear back, open the application and click **Mark interviewing**, **Mark offer** or **Mark rejected**. Do it the day you hear: reply times are counted to the day you record the news, not the day the email arrived.

## What each status means

| Status           | Meaning                                                           | Your turn?                          |
| ---------------- | ----------------------------------------------------------------- | ----------------------------------- |
| Discovered       | Found, and waiting to be filtered and scored                      | No                                  |
| Filtered out     | Broke one of your rules                                           | Only if you disagree                |
| Scored           | Just scored. It moves on within moments                           | No                                  |
| Below threshold  | Scored under your minimum                                         | Only if you disagree                |
| Tailoring        | The documents are being written, or waiting for tomorrow's budget | No                                  |
| Ready for review | Written and checked                                               | **Yes**                             |
| Needs attention  | Stopped, and needs a decision                                     | **Yes**                             |
| Approved         | You approved it, but it hasn't been sent                          | **Yes**, until the runner is set up |
| Submitting       | The runner is filling in the form                                 | No                                  |
| Submitted        | The application was sent                                          | Record what you hear back           |
| Interviewing     | They want to talk to you                                          | Record the outcome                  |
| Offer            | You have an offer                                                 | No                                  |
| Rejected         | They said no                                                      | No                                  |
| Withdrawn        | You pulled out                                                    | No                                  |
| Skipped          | You passed on it. This is final                                   | No                                  |
| Closed           | The posting was taken down                                        | No                                  |

## Changing what it looks for

Open **Settings** and edit **Search preferences**. The main ones:

- **Title phrases** and **Exclude title words** decide which jobs are considered at all. If you're seeing too few jobs, start here.
- **Remote** and **Cities** set where you'd work.
- **Minimum base salary** drops jobs that openly pay less.
- **Minimum score to tailor** sets how good a match must be. Lower means more applications and more spending.
- **Scoring guidance** is for preferences in your own words, such as "prefer product companies". It nudges scores and never rules a job out.
- **Daily LLM budget** is the most that can be spent on Claude in a day.
- **Autonomy mode** should stay on **Review every application**. Automatic approval isn't finished.

Changes apply within about 5 minutes, to postings that haven't been processed yet. Jobs already filtered out or scored aren't reconsidered, but you can have any of them written from the **Jobs** page.

To pause everything, turn off **Pipeline enabled** in Settings. **Submissions enabled** only affects the runner.

## Updating your profile and companies

Your profile is the only source of facts for your applications. If something is missing or wrong on resumes, fix it there. These files live on your Mac, and there's no page for them in the app:

| File                       | What's in it                                            |
| -------------------------- | ------------------------------------------------------- |
| `profile/profile.yaml`     | Your jobs, achievements, skills, projects and education |
| `profile/answers.yaml`     | Your saved answers and equal opportunity choices        |
| `profile/preferences.yaml` | The same preferences you see in Settings                |
| `config/companies.yaml`    | The companies to check                                  |

**The easy way:** ask Claude Code, for example "add Acme to my companies" or "add this achievement to my profile". It checks the change, shows it to you and uploads it.

**By hand:** answers and preferences you change in the app are saved online, not on your Mac, so get those first:

1. Run `pnpm ja config pull`.
2. Edit the file.
3. Run `pnpm ja config validate` to check it.
4. Run `pnpm ja config push` to upload it.

New companies are checked from the next run. A profile change affects applications written after it. Regenerate an existing one to pick it up.

## How it keeps applications truthful

- Every resume line must point to something in your profile.
- An automatic check looks for numbers, skills, roles and claims your profile doesn't support.
- If those pass, Claude does a second review for overstated or unsupported wording.
- If something fails, the text is rewritten once. If it fails again, it goes to **Needs attention** instead of slipping through.
- Text that gives away how it was written, such as "the candidate" or "my profile doesn't include", is caught too. So are colons and em dashes in letters and AI drafts.

The checks can be too cautious. If a flagged line is true, you can approve it as is. They can also miss things, so read the AI drafts before you send them.

_Technical detail: [documents.md](documents.md) and [llm.md](llm.md)._

## Costs and limits

| Limit                    | Today's setting    | Why                                    |
| ------------------------ | ------------------ | -------------------------------------- |
| Claude spending          | $5 a day           | A hard stop. Work resumes the next day |
| Applications per company | 2 in 30 days       | Avoids flooding one employer           |
| Repeat postings          | Hidden for 60 days | You don't see the same job twice       |
| Runner submissions       | 10 a day           | Only matters once the runner is set up |

Scoring a job costs about 2 cents. Writing an application is estimated at 25 to 50 cents. Filtering is free. The budget resets at midnight UTC, which is early evening in Chicago. **Settings** shows what's been spent today.

AWS hosting is billed separately. You get an email if it goes over $25 in a month, and another at $50.

The company limit stops new applications from being written for that company until older ones pass 30 days. You can still ask for one from the **Jobs** page. You can change the limit in Settings.

## Emails you get

- **Daily summary**, at 13:00 UTC (7am in Chicago in winter, 8am in summer): what's ready, what needs you and today's spending. It's only sent if something is waiting.
- **Alerts**, when something breaks or needs notice, such as no successful search in 14 hours or the budget reaching 80% or 100%. A budget alert is normal while a backlog is being processed.

**An alert named `RunnerStale`** means you clicked Approve on something and the runner isn't there to send it. Until the runner is set up, that's expected: nothing is broken. Open the job from **Approved, not sent yet** in your **Review queue**, apply by hand, then click **I applied: mark as submitted**.

If you get an alert you don't understand, paste it to Claude Code.

## The runner: automatic submission

The runner is an optional program that would send approved applications for you. **It's built for Greenhouse, but it isn't set up, so today you apply by hand.**

Once set up, it would run on your Mac every 15 minutes while you're logged in:

1. Pick up applications you've approved.
2. Open the form in Chrome and fill it in.
3. Send it and save screenshots as proof.
4. Stop and notify you if there's a captcha, or if anything is unclear.

It never sends the same application twice on its own. If it can't tell whether a form went through, it stops and asks you to check.

It runs on your Mac because employers' forms use bot checks that tend to distrust cloud servers. On your Mac you can also complete a captcha yourself. It doesn't try to get around those checks.

**To set it up,** follow section 6 of [owner-todo.md](owner-todo.md). You'd sign it in, do 10 practice runs that can't send anything, then watch the first five real ones.

**Alternatives being considered:** a browser extension that fills in the form in your own browser and leaves the sending to you. This isn't planned yet. Running it in the cloud is due to be decided in milestone M10.

_Technical detail: [runner.md](runner.md)._

## Email tracking

Email tracking is built but **not set up**. Once it is, job emails you forward would update your applications:

- A rejection or interview request updates the status when the match is certain. Otherwise the app suggests the change and you confirm it.
- A confirmation is added to the application's history.
- Anything it can't match goes to the **Inbox** page, for you to link or dismiss.

Until then, record results yourself on the application's page. Setup needs a domain you own and a Gmail filter: see section 7 of [owner-todo.md](owner-todo.md).

## Your data and privacy

- You're the only user. Signing in needs your password and a code from your authenticator app.
- Your profile and documents are stored in your own private AWS account. Your real profile isn't in the code repository.
- Claude receives the posting along with your profile and answers, so it can score and write.
- Employers only see what you send them.
- If you set up email tracking, only the emails your filter forwards ever leave your inbox.
- To delete everything about one job, ask Claude Code to purge it.

_Technical detail: [security.md](security.md)._

## When something looks wrong

| What you see                               | Likely reason                                                            | What to try                                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| Nothing new for a day                      | The budget is spent, or no posting passed your filters                   | Check **LLM spend today** and **Last discovery** in Settings                              |
| Nothing new for several days               | The app is paused, or something broke                                    | Check that **Pipeline enabled** is on, and look for alert emails                          |
| An application is stuck in **Tailoring**   | The day's budget ran out                                                 | Wait until tomorrow. It resumes by itself                                                 |
| **Sign-in failed**                         | An old sign-in address, or your browser is blocking storage for the site | Click **Try again**. If it keeps happening, allow site data for the app in your browser   |
| **Approve** is greyed out                  | A question needs your answer, or there are no documents yet              | Read the note above the button                                                            |
| A job you expected isn't there             | It was filtered out, scored low or isn't on your list                    | On **Jobs**, enter the company's `token` from `config/companies.yaml` and try each status |
| Too many poor matches                      | Your titles are too broad, or the minimum score is too low               | Exclude title words, or raise the minimum score                                           |
| No answers on an application               | The company uses Lever or Ashby                                          | Use the resume and answer the form yourself                                               |
| A download or PDF won't open               | The link expired. Links last 5 minutes                                   | Reload the page                                                                           |
| The page looks out of date after an update | Your browser has the old version                                         | Refresh the page                                                                          |

Still stuck? Ask Claude Code and mention the job title and company.

## What's next on the roadmap

**Working now:** finding, filtering, scoring, writing, reviewing, applying by hand and tracking.

**Built, but needs setup from you:**

- **M7, the Greenhouse runner:** sends approved applications from your Mac. [More above](#the-runner-automatic-submission).
- **M8, email tracking:** updates applications from your job emails. [More above](#email-tracking).

**Still to build:**

- **M9, Lever and Ashby:** prepared answers and automatic submission for companies on those two systems.
- **M10, more automation:** send strong matches without review, within limits you set. Also more on the dashboard (spending, and how often you edit what it writes), a weekly summary, and a decision on running the runner in the cloud.

**Ideas for later, not scheduled:**

- Help filling in Workday applications
- Cheaper scoring in bulk
- Different starting resumes for different kinds of role
- Company details, such as size and funding, to improve scoring
- Flagging companies where someone could refer you
- Interview preparation notes

The full plan is in [roadmap.md](roadmap.md), and the setup steps that need you are in [owner-todo.md](owner-todo.md).

## Words you'll see

| Word        | Meaning                                                                       |
| ----------- | ----------------------------------------------------------------------------- |
| Pipeline    | The automatic steps: find, filter, score, write                               |
| Tailoring   | Writing a resume, cover letter and answers for one job                        |
| Threshold   | The minimum score a job needs before an application is written                |
| Answer bank | Your saved answers to common form questions                                   |
| Version     | One draft of an application. Each edit or rewrite makes a new one             |
| LLM         | The kind of AI that Claude is. "LLM spend" means what Claude has cost         |
| Runner      | The optional program on your Mac that would send approved applications        |
| ATS         | The system a company uses for hiring, such as Greenhouse, Lever or Ashby      |
| Heartbeat   | The last time the runner checked in. "None yet" is normal until you set it up |
| EEO         | Voluntary equal opportunity questions, such as gender or veteran status       |
