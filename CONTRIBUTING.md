# Contributing to Waitless

Thanks for helping. Waitless talks to patients for a clinic. Changes that keep it from giving medical advice, keep emergencies pointed to real help, collect as little about patients as it can and keep the clinic in charge of its own calendar are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. Run `npm ci` once. The only package is Anthropic's official SDK, which Waitless loads only if you add a Claude API key.

```bash
npm run dev     # the dashboard at http://localhost:8080/app/ and the chat at /chat/
npm test        # open times, booking, the conversation, safety checks, texts and reminders
npm run build   # after changing src/, copy it into the demo
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the dashboard, the patient chat, text messages from Twilio, and reminders. |
| `src/slots.js` | Open times: each provider's hours, appointment lengths, blocked time and existing bookings. |
| `src/safety.js` | Spotting emergencies and medical questions in what patients write. |
| `src/chat.js` | The conversation: booking, changing or cancelling, questions and messages for the team. |
| `src/core.js` | Services, providers, appointments, requests, reminders and the dashboard's routes. |
| `src/claude.js` | Optional: asking Claude which of your own answers fits a question. |
| `src/twilio.js` | Sending texts and checking that texts came from Twilio. |
| `src/sim.js` | A made-up dental practice, for the demo and the tests. |
| `site/app/` | The staff dashboard. Also the demo. |
| `site/chat/` | The patient chat you put on your website. |
| `test/` | Tests using Node's built-in test runner. |

## Guidelines

- **No medical advice.** Waitless answers only from the clinic's own written answers. Anything about symptoms, medicines or results goes to the team.
- **Emergencies first.** Words that may mean an emergency are checked before anything else, and the patient is told to call the emergency number straight away.
- **Only what's needed.** A name, a phone number or email, and the type of appointment. Conversations are deleted after the number of days the clinic sets.
- **Open times come from the schedule,** never from Claude.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
