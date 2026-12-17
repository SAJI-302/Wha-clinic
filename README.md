# Wahab Clinic Website

A deployable clinic token booking and management MVP built with Node.js, Express and Upstash Redis.

## Features
- Public patient portal: choose a doctor, book an online token and view queue status.
- Separate daily token counters for each doctor (`W-001`, `M-001`).
- Reception/admin: register walk-in patients and manage queue/payment status.
- Doctor accounts: see only their own appointments, queue and received income.
- Admin: manage doctors and consultation fees, add specialist services, edit clinic details and view reports.
- Responsive English UI.
- Redis-backed persistence through Upstash REST API.

## Important before launch
This is a functional starter/MVP, not a certified hospital information system. Before storing real patient medical records, arrange a security review, backups, access audit, privacy notice and operational testing. Do not store diagnoses or sensitive clinical notes in this starter.

## Local setup
1. Install Node.js 20 or newer.
2. Create an Upstash Redis database and copy its **REST URL** and **REST TOKEN** (not the Redis TCP URL/password).
3. Copy `.env.example` to `.env` and fill every value with strong unique passwords and a long random `JWT_SECRET`.
4. Run:
   ```bash
   npm install
   npm start
   ```
5. Open `http://localhost:3000`.

## Render deployment
1. Upload the extracted project files to a new GitHub repository. Include `package.json`, `server.js`, `render.yaml`, `public/` and `.gitignore`. Do **not** upload `.env`.
2. In Render, choose **New + → Web Service → Build and deploy from a Git repository**, then connect the repository.
3. Render should detect `render.yaml`. If it does not, use:
   - Runtime: Node
   - Build command: `npm install`
   - Start command: `npm start`
4. In Render → your service → **Environment**, add:
   - `UPSTASH_REDIS_REST_URL` = Upstash REST URL
   - `UPSTASH_REDIS_REST_TOKEN` = Upstash REST token
   - `ADMIN_PASSWORD` = strong admin password
   - `RECEPTION_PASSWORD` = strong reception password
   - `DOCTOR_WAHAB_PASSWORD` = strong password for Dr Wahab login
   - `DOCTOR_MIRAL_PASSWORD` = strong password for Dr Miral login
   - `JWT_SECRET` = long random secret (if Render did not generate it)
   - Optional usernames: `ADMIN_USERNAME` (default `admin`), `RECEPTION_USERNAME` (default `reception`)
5. Save changes and deploy. Wait for **Live** status.
6. Open the Render URL. Public patients can book from the home page. Staff use **Staff Portal**.

## Initial staff logins
The usernames are:
- Admin: value of `ADMIN_USERNAME` (default `admin`)
- Reception: value of `RECEPTION_USERNAME` (default `reception`)
- Dr. Wahab: `wahab`
- Dr. Miral: `miral`

Passwords are the values you set in Render Environment. The app does not ship with a default password. Do not share staff passwords with patients.

## Existing database note
The app initializes doctor/service/settings data only when those keys are absent. It does not overwrite existing appointments on redeploy. If you have another app using the same Upstash database, use a separate database for this clinic to avoid key collisions or unexpected data mixing.

## Current limitations / next hardening
- Patient self-booking is open to the public; add OTP/phone verification and abuse controls before production.
- Queue status refreshes on page refresh / periodic public refresh; no SMS or WhatsApp notifications are included.
- Staff user creation/password changes are environment-managed; no in-app user/password management yet.
- The date boundary uses UTC; configure clinic timezone handling before operational use.
- No medical notes or diagnosis module is provided.
- Admin report endpoint currently defaults to today; date range API supports `from` and `to` query parameters.
