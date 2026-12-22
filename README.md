<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/waitless-logo-on-dark.svg">
    <img src="assets/brand/waitless-logo.svg" alt="Waitless" width="220">
  </picture>
</p>

<p align="center"><b>Patients book themselves at 10 PM. Your phone stays quiet.</b><br>Patient booking for small medical and dental practices, run on your own server. Patients book, move or cancel an appointment and get answers to common questions from a chat on your website or by text message, any time. It never gives medical advice.</p>

<p align="center">
  <a href="https://amancollective.github.io/waitless/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#set-it-up">Set it up</a> ·
  <a href="#safety-and-privacy">Safety and privacy</a>
</p>

![Two screens from Waitless with a made-up dental practice. On the left, the patient chat on a phone: Maria Gonzalez books a check-up and cleaning for Tuesday at 12:00 PM with the hygienist, gets a booking code, then asks where to park and gets the practice's own answer. On the right, the front desk's Today page: 7 patients with their times and statuses, the two booked online lately, and 2 messages waiting, including a health question the chat passed to the team.](docs/example.png)

## What it does

1. **Booking.** Patients pick what they need (a check-up, a new patient exam, tooth pain) and see the first open morning and afternoon times over the next few days, or later ones. Open times come from each provider's weekly hours, the length of each appointment type, what's already booked and the time you've blocked, with the notice you set. They give a name and a mobile number (and an email if they like), and get a text with a booking code.
2. **Changing and cancelling.** On the chat, with the booking code and the phone number on the booking; after five wrong tries the chat asks them to call. By text, by replying from the same number.
3. **Reminders.** A text the day before (or when you set), with "Reply C to confirm". Email when there's no mobile number.
4. **Your answers.** You write the answers to common questions: parking, insurance, prices, hours, children. The chat answers with your words only. With a Claude API key, Claude helps pick which of your answers fits a question; it never writes one.
5. **Messages for the team.** Anything the chat can't answer, and every question about someone's health, becomes a message on the **Messages** page with the patient's name and number, and an email to the front desk.
6. **By text.** With a [Twilio](https://www.twilio.com) number, patients can do all of this by text, replying with numbers. STOP is respected.
7. **The dashboard.** Today's patients with their status (booked, confirmed, arrived, didn't come), the schedule, booking by hand, blocked time, conversations, and your services, providers, hours and answers.

**Tested how.** Open times (hours, lunch breaks, bookings, blocked time, notice, the booking window), the whole booking conversation, a time being taken while someone decides, changing and cancelling with the code, locking after wrong codes, the emergency and health-question checks, answers, texts (booking, STOP, START, confirming), reminders, deleting old conversations, Twilio's signature, the server's sign-in and the dashboard are tested in [test/](test/), with texts and emails recorded instead of sent. **It hasn't been run with a real Twilio number, mail server or the Claude API yet,** and it hasn't been checked by a clinician or a lawyer. Please [open an issue](https://github.com/amancollective/waitless/issues) with what you find.

[Try the demo](https://amancollective.github.io/waitless/app/). It runs the real code in your browser, with a made-up dental practice in Austin and a few days of bookings, texts and messages. Open **Patient chat** to book as a patient, or try writing "I have chest pain". Nothing is sent.

## Install it

You need [Node.js](https://nodejs.org) 22 or newer.

```bash
git clone https://github.com/amancollective/waitless.git
cd waitless
npm ci
npm start
```

Open [http://localhost:8080/app/](http://localhost:8080/app/) for the dashboard and [http://localhost:8080/chat/](http://localhost:8080/chat/) for the patient chat. Without a password, the dashboard only answers on that computer.

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. Set `WAITLESS_PUBLIC_URL` to the address Render gives you, or your own domain. Your data is kept on a disk, which needs one of Render's paid plans. Sign in with the `WAITLESS_PASSWORD` that Render made for you, under **Environment**.

**With Docker:**

```bash
docker build -t waitless .
docker run -d -p 8080:8080 -v waitless-data:/data \
  -e WAITLESS_PASSWORD='choose-a-long-password' \
  -e WAITLESS_PUBLIC_URL='https://book.yourpractice.com' \
  -e WAITLESS_EMBED_ORIGINS='https://www.yourpractice.com' \
  waitless
```

## Set it up

1. **Your practice,** under **Settings**: name, phone, address and time zone, and the emergency number and crisis line patients are given (911 and 988 in the US).
2. **Services and people:** your appointment types and how long each takes, your providers with the types they see and their hours for each day (like `08:00-12:00, 13:00-17:00`), and your answers to common questions.
3. **Booking rules:** how much notice you need, how far ahead patients can book, how often appointments can start, and how long conversations are kept.
4. **The chat on your website:** link to `https://<your Waitless>/chat/`, or show it in a frame, and add your website to `WAITLESS_EMBED_ORIGINS`:

   ```html
   <iframe src="https://book.yourpractice.com/chat/" title="Book an appointment" style="width:100%;max-width:420px;height:620px;border:0"></iframe>
   ```
5. **Texts (optional):** your Twilio Account SID, auth token and number. In Twilio, set the number's "A message comes in" webhook to `https://<your Waitless>/sms` (HTTP POST). Waitless checks every message's Twilio signature. In the US, texting from a 10-digit number needs A2P 10DLC registration with Twilio first.
6. **Email (optional):** your mail server, for confirmations to patients without a mobile and for telling the front desk about new bookings, cancellations, messages and possible emergencies.

## Safety and privacy

- **No medical advice.** The chat answers only with your written answers. Questions about symptoms, pain, medicines, results or treatment get "I can't give medical advice" and an offer to have the team call, or to book. Keep health advice out of your own answers too.
- **Emergencies first.** Every message is checked for words that may mean an emergency (chest pain, trouble breathing, heavy bleeding, swelling in the face or throat, and more) or a crisis (thoughts of self-harm). The patient is told to call the emergency number, or the crisis line, straight away, and the message goes to the top of **Messages** and to the front desk's email. The check is simple word matching, so it will sometimes go off when it needn't, and it can miss things: the chat says on every page that it isn't for emergencies.
- **Only what's needed.** A name, a mobile number or email, and the appointment type. Patients are asked to keep health details short. Conversations are deleted after 30 days (or what you set); appointments and messages stay until you remove them.
- **On your server.** `waitless.json` in the data folder holds your schedule, appointments, messages and conversations, with your passwords and keys encrypted. Keep the server and its backups private.
- **Your obligations.** Patient names, numbers and appointment times can be protected health information. Whether your setup meets HIPAA (or the rules where you are) depends on your hosting and every service in the path: your host, Twilio, your email provider, and Anthropic if you turn on Claude. You need the agreements those rules require (such as a business associate agreement) with each. Check with your compliance advisor before you use it with patients.

Waitless is not a medical device, and nothing it says is medical advice.

## Settings

| Setting | What it does |
| --- | --- |
| `WAITLESS_PASSWORD` | Your dashboard password. Needed on any server. |
| `WAITLESS_PUBLIC_URL` | The https address of this server. Needed for texts from Twilio, and for links in emails to the front desk. |
| `WAITLESS_EMBED_ORIGINS` | Websites allowed to show the chat in a frame, separated by spaces, such as `https://www.yourpractice.com`. |
| `WAITLESS_SECRET` | Optional. Encrypts your passwords and keys, and signs sign-ins. Without it Waitless makes one and keeps it in the data folder. |
| `WAITLESS_DATA_DIR` | Where everything is kept. Default `./data`. |
| `WAITLESS_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

## Making changes

```bash
npm test        # open times, booking, the conversation, safety checks, texts and reminders
npm run build   # copy src/ into the demo after you change it
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Want help?

Waitless is made by **Aman Dudeja**. To get it set up for your practice, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Waitless is released under the [GNU Affero General Public Licence, version 3](LICENSE). If you offer a changed version to others as a service, you must share your changes under the same licence.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The demo's practice and patients are made up. Twilio is a trademark of Twilio Inc., and Claude of Anthropic; Waitless isn't made by or connected with either. The Waitless name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
