# Security

Journeyman runs the code you write, so it runs that code in a sandbox. Your programs cannot reach the internet or change
files outside your workspace, and the app installs only packs signed with our published key. If you find a way around
any of this, please tell us privately.

## Reporting a problem

Please report a security problem privately, not in a public issue:

- through GitHub's **Report a vulnerability** button on this repository's Security tab, or
- by email to **support@crystalwardenlabs.com**, with "Security" in the subject.

Say what you found, where (the file and line, or what you did in the app), the app version (Help > About) and your
operating system, and how to reproduce it. We will acknowledge a report within five working days, keep you informed
while we fix it, and credit you when the fix is released, unless you would rather not be named.

## How a report is handled

One person at Crystal Warden Labs coordinates each report from the first reply to the published fix, and is the
reporter's single contact. A report made through **Report a vulnerability** becomes a private GitHub security advisory,
where the reporter and the people fixing the problem work on it together, and only they can see it.

We aim to release a fix within 90 days of the report, sooner for a problem that is being exploited. The advisory is
published when the fix is released, on a date agreed with the reporter, and names the affected versions and the fixed
one. If a fix will take longer, we say so and agree a new date rather than let the report go quiet.

## What is in scope

- A program you run, or a tool, reaching outside the sandbox: writing outside the workspace, reaching the network,
  or running something other than what you asked for.
- The app accepting a pack, a pack update or a toolchain that was not signed by a trusted key, or that was changed
  after it was signed, including through the Library's "go back to version" for an installed pack.
- The local AI mentor or its server reachable from another computer, or sending anything off the computer. On this
  computer the server answers only the app. It asks every request for a key made at each launch and held in the
  app's memory. Its CORS allows only the app's own pages, so a web page open in a browser cannot use it.
- Your data (code, the Practice Record) leaving the computer, or surviving Delete My Data.

Your own programs doing what they were written to do, inside the sandbox, are not security problems.
