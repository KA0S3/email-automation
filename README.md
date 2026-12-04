# Outreach Control

Import a contact list, review your message, and send once per address. The local dashboard remembers processed addresses across lists and providers so a later upload can skip them.

## Start the dashboard

Install Node.js 24 or later. Clone the repository and start the dashboard:

```sh
git clone https://github.com/KA0S3/email-automation.git
cd email-automation
npm ci
npm start
```

Open [Outreach Control](http://localhost:4317). On Windows, you can also double-click `start-outreach.cmd`. **Setup** opens on your first visit and is available from any tab. A downloadable [example CSV](contacts.example.csv) and preview samples are included.

The monitor shows whether the local server is reachable, when the next email attempt is eligible, how many emails the provider accepted, and the latest recorded replies. **Declines** opens the list of recorded declines and unsubscribes. Record replies from your inbox in **Activity**. The dashboard refreshes every few seconds.

On Windows, you can minimize the launcher while sending. Closing the browser leaves the server running. Closing the terminal that owns the server stops scheduled sending, and an open Monitor tab will show **Server offline** within a few seconds. If the launcher shows **Press any key to continue** after a stop message, the server process has already exited. Reopen the launcher and look for **Server live** and the queue status.

After updating the project, double-click **restart-outreach.cmd**. It pauses the queue, waits for any active send to finish, and starts the updated app in a fresh dashboard tab. Reconnect your provider when you’re ready to send.

## Connect your email provider

The **Providers** tab walks through Microsoft 365, Gmail or Google Workspace, iCloud Mail, custom TLS SMTP, Resend, and Twilio SendGrid. Setup happens in the dashboard. Microsoft 365 uses delegated Graph `Mail.Send` with Entra sign-in. SMTP connections verify sign-in before enabling the queue. The API providers validate the key when accepting their first message. Use a sender the provider has authorized and a mailbox you monitor for replies.

The app saves non-secret setup fields and keeps provider credentials in memory for the current session. If you restart it, reconnect the provider and resume the queue. Keep the app running and the computer awake during the sending window. To prefill Microsoft tenant and app IDs on first launch, copy [.env.example](.env.example) to `.env` and fill in `MICROSOFT_TENANT_ID` and `MICROSOFT_CLIENT_ID`.

### Microsoft 365 app registration

1. Create a single-tenant app under **App registrations** in [Microsoft Entra](https://entra.microsoft.com/).
2. Under **Authentication**, add the **Mobile and desktop applications** platform with `http://localhost:4317/oauth/callback` as the custom redirect URI. Enable **Allow public client flows**. [Microsoft desktop app registration guide](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration)
3. Open **API permissions → Add a permission → Microsoft Graph → Delegated permissions**. Select **Mail.Send** and add the permission.
4. Open the app’s **Overview** page. Copy **Directory (tenant) ID** and **Application (client) ID** into the matching fields in **Providers → Microsoft 365**.
5. Click **Sign in with Microsoft** and choose the work mailbox you want to send from. If you see **Need admin approval**, ask your Microsoft 365 administrator to approve the app’s delegated **Mail.Send** permission, then try again.

For Microsoft 365, the mailbox display name appears in the recipient’s From line. An administrator can change it in [Microsoft 365 or Exchange](https://learn.microsoft.com/en-us/exchange/recipients/user-mailboxes/user-mailboxes). Other providers can set **Sender display name** on the **Providers** tab.

## Send a contact list

After editing, choose **Save template** and then **Update all pending** to apply the saved wording and layout across draft and queued emails. A send already in progress uses the version it started with.

Open **Edit what generated fields say** to change the wording behind `{{greeting}}`, `{{source_details}}`, and `{{sender_site_line}}`. Use the preview samples to check wording with and without a contact name or source link.

1. In **Template**, enter a sender name, subject, and message, or load a TXT or JSON template. Save the template before importing contacts. Optional email images can use public HTTPS links. Insert fields with the on-screen builder. `{{name | company | "there"}}` uses the first nonempty choice. Preview with a complete contact, a company-only contact, an email-only contact, or the latest imported contact.
2. In **Contacts**, upload a CSV or TSV. Confirm the email column and map any optional details. Missing name and company fields use the template fallback. Unmapped columns can still be used in a template, for example `{{csv.region}}`. Rows with unusable emails stay in the preview so you can correct them before another upload.
3. Press **Play** in Contacts to import and queue eligible addresses in one step. You can also save the list for later and press Play from Monitor. The app freezes the messages as they are queued and shuffles the send order. **Lists & review** is available for optional preview and delivery troubleshooting.
4. In **Schedule**, set the sending days and hours, minutes between attempts, and an optional daily cap. The default is one attempt every four hours, 08:00–17:00 Johannesburg time. An overnight window uses the weekday it opens. Watch **Monitor** for queue totals and recent outcomes. Pausing stops new attempts. A request already in progress can still finish.
5. Use **Activity → Sent emails** and click a subject to read the rendered email and its timeline. Record mailbox replies in **Activity**. For ambiguous outcomes, check the provider logs and resolve the attempt in **Lists & review**. The address stays excluded regardless of how the attempt is resolved.

## Send a test email

Open **Test email**, paste a CSV header and one contact row, and click **Preview email**. Enter an inbox you can check and click **Send real test**. The provider sends it immediately, even when the queue is paused.

## Data and one-time sending

The app binds to localhost and is designed for a single operator on a trusted computer. Restrict access to the project and its `data` folder with your operating system’s permissions. Keep the SQLite database when upgrading or migrating because it contains the key used to recognize processed addresses.

Draft, queued, and unresolved addresses need the original details and email text to support review. When an attempt reaches a definite result or is closed by the operator, the app removes the contact profile and message text from the active contact record. It keeps a keyed digest of the normalized address, status, outcome, and relevant timestamps. Activity stores the rendered email and delivery address for accepted campaign sends and test attempts, and the address for outcomes recorded by the operator. These snapshots, unresolved attempt details, and activity events expire after 90 days. Earlier sends may have timeline events only. Provider and mailbox history are governed by their own retention settings.
