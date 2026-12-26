# What LeadFlow does, in detail

The short version is in the [README](../README.md).

## Website chat

One `<script>` tag adds a chat button to any website, in the clinic's colours. Answers questions about treatments, prices, insurance, payment plans, hours and location from the clinic's own knowledge base, follows the conversation ("what about veneers?"), handles several questions in one message, typos and texting shorthand. Times appear as tap-to-book buttons, contact details go in a short form, emergencies get a call card, and bookings get a confirmation card with add-to-calendar.

## Medical safety

Deterministic rules run first: swelling spreading to the eye or neck, trouble breathing/swallowing, fever with swelling, jaw injury → *call 911 / go to the ER*. Knocked-out tooth, severe pain, abscess, broken tooth → first-aid guidance, the clinic's number, urgent staff alert. Never diagnoses, never recommends medicines or doses.

## Real knowledge

71 patient-information articles plus 7 clinic-policy templates (implants, aligners, veneers, whitening, root canals, gum disease, emergencies, aftercare, children, pregnancy, medicines, older adults…). Every clinical fact was checked against published patient information (ADA, NHS, CDC, NIH, Mayo Clinic, Cleveland Clinic, AAE, AAO and others), and each article lists its sources in the dashboard. It works out *what* is being asked (how long it takes vs. how long it lasts, pain, safety, cost, aftercare…) and quotes the sentence that answers it. Prices are quoted **only** if the clinic sets them; clinic policies stay unpublished until filled in.

## Website import

Paste the clinic's website address and LeadFlow reads up to 15 of its pages (same site only, public addresses only, robots.txt respected), then suggests prices for its treatments, wording for its insurance, financing, new-patient and cancellation policies, its FAQs, and its phone number, address and opening hours. The clinic ticks what to add; text arrives as hidden drafts to check and publish.

## Booking

Understands "next Tuesday afternoon", "after 4", "Oct 20 at 10:30", offers real free slots inside opening hours (clinic time zone, DST-safe), books them as *Requested*, and never double-books.

## Leads

Contact details captured from natural conversation ("I'm Maria, maria@x.com"), merged into one lead per person, scored 0–100 with the reason for every point (treatment value, booking, urgency, buying signals…).

## Follow-up

Emails at day 0, 1, 3 and 7, written from the knowledge base for the treatment the lead asked about. They stop automatically when the lead books, replies, opts out, unsubscribes, or staff mark them done. Appointment confirmations and staff alerts too.

## Reminders

Appointment reminders (24 h and 2 h before by default) with a page where the patient confirms, picks another time or cancels; a cancelled slot is offered to waitlisted patients; review request and check-up recall after a completed visit; no-show follow-up; an optional "still thinking about it?" for leads that went quiet; a morning digest for the team. Every email is re-checked just before it goes out (a reminder for a cancelled visit is skipped, with the reason in the Outbox). Settings → Reminders.

## AI Center

The assistant's workload (chats, share handled without the team, after-hours share, bookings, busiest hours), answer quality (questions it couldn't answer, answers patients corrected, most-used articles), setup checks with links to fix them, a self-test that asks it common questions with the clinic's own knowledge, and library update status.

## Calendar

A week of visits against the opening hours, with closed days and overlaps shown. Drag to move, click to book, a warning that names who is already booked, and an email to the patient with the new time. Patients can move their own visit to a free time from the link in their reminder. A private address feeds the schedule to Google Calendar, Outlook or Apple Calendar.

## Dashboard

What came in after hours, each number against the period before, an activity chart, *needs a person* queue, a lead board and list with spreadsheet export, search across leads, chats and articles, light and dark themes, a layout made for phones, full transcripts with *why the assistant said that* (intent, confidence, sources), appointments workflow, knowledge editor with a live test console, email log, team roles, opening hours, widget install with live preview.

## Learning loop

Questions the assistant couldn't answer are listed on the overview with a one-click "Teach an answer". New articles are used immediately. Corrections and new articles in the built-in library reach every clinic on the next start, without overwriting anything a clinic reworded, priced or deleted.

## Multi-clinic

Every clinic is isolated (all queries scoped by organization). Roles: Owner, Admin, Staff, Viewer. When a patient asks to be forgotten, an owner or admin can delete their details, emails and chats together.
