export const guide = {
  import: ['Load a list and press Play', 'Drop a CSV or tab-separated export. The app finds the email column and shows a count of who can be sent an invitation. Adjust the mapping if it guessed wrong. Play imports and queues the eligible addresses in shuffled order. Blank or invalid emails, duplicates and previously recorded addresses are skipped.'],
  template: ['Load or write the email', 'Write a message or load a text or JSON template. Edit the subject and message. You can insert fields with fallbacks, such as the company name when the person’s name is missing. Save edits before pressing Play. The live preview is optional.'],
  review: ['Inspect a list when you need to', 'Open a saved list to check contact details and personalized messages. Routine sending starts from Play in Contacts or Monitor. Use this tab for optional checks, changes to draft lists, and resolving uncertain send outcomes.'],
  schedule: ['Plan when mail goes out', 'Choose the days, hours and minutes between attempts. All times are Johannesburg time. Overnight windows belong to the day they open. An optional daily limit counts attempts, including failed ones, and resets at midnight. Pausing stops new attempts immediately. A send already in progress can still finish.'],
  provider: ['Connect a sender', 'Choose a provider from the menu and follow its steps. The app saves non-secret setup fields on this device. Sign-ins, app passwords and API keys are held in memory until you disconnect or stop the process. Keep the app running and the computer awake during sending hours.'],
  activity: ['Check results and record replies', 'Accepted means the provider accepted the request. Check the sending mailbox for replies and the provider for delivery issues. Record explicit subscriptions, refusals or withdrawals here. The app sends the invitation once and sends no follow-up. Completed addresses are remembered by a keyed fingerprint so later lists can skip them.']
};

export const providers = {
  graph: {
    name: 'Microsoft 365', credential: '',
    steps: [
      'In Microsoft Entra, create a single-tenant app registration. Copy the Directory (tenant) ID and Application (client) ID.',
      'Under Authentication, add a Mobile and desktop applications platform with the custom redirect URI http://localhost:4317/oauth/callback. Allow public client flows.',
      'In your app registration, open API permissions → Add a permission → Microsoft Graph → Delegated permissions. Search for Mail.Send, tick its checkbox, and select Add permissions. This lets Outreach Control send mail through the mailbox you sign in to.',
      'Return to your app registration’s Overview page. Copy Directory (tenant) ID and Application (client) ID into the matching fields below.',
      'Select Sign in with Microsoft and choose the work mailbox that should send the emails. If Microsoft says Need admin approval, ask your Microsoft 365 administrator to approve this app’s delegated Mail.Send permission, then try again.'
    ],
    link: ['Open Microsoft Entra admin center', 'https://entra.microsoft.com/']
  },
  gmail: {
    name: 'Gmail / Google Workspace', credential: 'Google app password',
    steps: [
      'Turn on 2-Step Verification and create an app password in your Google account. A Workspace administrator may need to allow app passwords.',
      'Enter your full Gmail or Workspace email address and paste the app password. The app sets smtp.gmail.com with TLS automatically.',
      'Connect to verify SMTP sign-in. Replies go to the From address unless you set a separate Reply-To.'
    ],
    link: ['Google app password guide', 'https://support.google.com/accounts/answer/185833']
  },
  icloud: {
    name: 'iCloud Mail', credential: 'Apple app-specific password',
    steps: [
      'Enable two-factor authentication on your Apple Account, then create an app-specific password.',
      'Enter your full iCloud Mail address and the app-specific password. The app sets smtp.mail.me.com with STARTTLS automatically.',
      'Connect to verify SMTP sign-in. Check iCloud Mail for replies.'
    ],
    link: ['Apple iCloud SMTP guide', 'https://support.apple.com/en-us/102525']
  },
  smtp: {
    name: 'Custom SMTP', credential: 'SMTP password or app password',
    steps: [
      'Find the outgoing SMTP hostname, port, encryption type and credential in your provider’s settings. Use a sender that the account is authorized to use.',
      'Choose STARTTLS with the provider’s submission port (often 587) or direct TLS (often 465). Enter the exact SMTP username and password or provider-issued app password.',
      'Connect to verify SMTP sign-in. Use a monitored Reply-To address for subscriptions and refusals.'
    ],
    link: ['SMTP connection settings', 'https://nodemailer.com/smtp']
  },
  resend: {
    name: 'Resend', credential: 'Resend API key',
    steps: [
      'Add and verify your sending domain in Resend, then create a sending API key for that domain.',
      'Enter an address on the verified domain. Use a mailbox you monitor as the Reply-To address.',
      'Load the API key here. Check Resend’s logs for acceptance or delivery details after sending.'
    ],
    link: ['Resend email API guide', 'https://resend.com/docs/api-reference/emails/send-email']
  },
  sendgrid: {
    name: 'Twilio SendGrid', credential: 'SendGrid API key',
    steps: [
      'Verify a sender or authenticate your domain in SendGrid. Create a restricted API key with Mail Send access.',
      'Enter a verified From address and a mailbox that will receive replies.',
      'Load the API key here. Check SendGrid Activity for acceptance or delivery details after sending.'
    ],
    link: ['SendGrid setup guide', 'https://www.twilio.com/docs/sendgrid/for-developers/sending-email/api-getting-started']
  }
};
