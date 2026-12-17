# MyTasks

A private, single-user daily task manager, calendar heatmap, and performance growth analytics web & mobile app (PWA).

## Features

- **Blank-Screen Private Access**: Unauthenticated users see only the login screen (or one-time single-owner setup on initial launch). All APIs and image attachments require an `HttpOnly` session cookie.
- **In-App Security Controls**: Change your password, update email, or lock all active sessions inside **Security & Preferences**.
- **Rich Daily Tasks**: Schedule tasks per day with Title, Description, optional Image attachment (client-optimized before upload), Deadline (date & time), Priority (`Low`, `Medium`, `High`, `Urgent`), Category, and optional estimated minutes.
- **Completion Details & Instant Undo**: Check off tasks with an inline **Completion details** box for notes/outcomes, plus immediate **Undo** via toast notification or right on the task row.
- **Automatic Next-Day Recreation & Manual Rescheduling**: Unfinished tasks with rollover enabled automatically carry over to the next day without falsifying past calendar ratios, or you can manually reschedule any task to another date along with a new deadline.
- **Interactive Monthly Calendar**: Navigate forward/backward by month with **Green** cells for 100% completed days, **Red** cells scaled in intensity by incompletion percentage (`(total - done) / total`), and `3/6 done` counts.
- **Performance & Growth Analytics**: Analyze completion rate, deadline adherence, streaks, category performance, and growth momentum across **Days**, **Weeks**, **Months**, and **Years**.
- **Web & Mobile Ready (PWA)**: Mobile-first bottom navigation and bottom-sheet modals on phones, desktop sidebar workspace on wide screens, system/light/dark themes, and installable PWA manifest.

## Commands

- **Development (Backend + Vite)**: `npm run dev`
- **Production Build**: `npm run build`
- **Production Start**: `npm start` (serves on `http://localhost:3000` and network `0.0.0.0:3000` for mobile testing over Wi-Fi)
- **Run Tests**: `npm test`
- **Typecheck**: `npm run typecheck`
- **Emergency Password Reset (CLI)**: `npm run reset-password`
