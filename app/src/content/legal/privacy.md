## In short

- Your work stays on your computer. Journeyman runs your code, keeps your practice record and runs its mentor model on your computer. We have no server that receives them.
- No account, no tracking, no advertising. The app sends no usage data, no crash reports and no analytics.
- The app goes online only when you ask it to, and only to the places listed below.

## What stays on your computer

Everything Journeyman stores lives in its folder on your computer, in the platform's application data folder.

| What | Why | Removed by Delete My Data |
|---|---|---|
| Your workspaces, the files you write | Your work | Yes |
| Your practice record, and the key that signs it | Proof of the work you did, on your terms | Yes |
| Progress and reading records | To pick up where you left off | Yes |
| Preferences, theme, text size and so on | Your settings | Yes |
| The app's log | To help diagnose a problem you report | Yes |
| The log of the mentor's own answers, kept for the AI text check | To tell you whether a piece of text was written by this computer's mentor | Yes |
| Installed packs, downloaded toolchains and the mentor model | To read and run code offline | No, they hold nothing of yours |

On a Mac with a Secure Enclave, the practice record's signing key is made and held inside the Secure Enclave and never leaves it. On other computers it is a file in the app's folder.

Delete My Data, in Settings, removes everything marked yes, at once and permanently. Deleting the app's folder removes the rest.

## When the app goes online

Only for these, and only when you start them.

| When | Where | What is sent |
|---|---|---|
| You accept the mentor model download | huggingface.co | An ordinary download request, your IP address and the file asked for |
| You ask the Rust book pack to download the Rust toolchain | static.rust-lang.org | An ordinary download request, your IP address and the file asked for |

Nothing else leaves your computer. In particular,

- The mentor runs on your computer. Your questions and its answers are never sent anywhere.
- Your programs run in a sandbox. They cannot reach the internet. Programs may serve or call pages on your own computer only, at 127.0.0.1. On macOS the sandbox is the system's, on Linux it is Landlock and a system call filter, and on Windows it is `wincage.exe`, installed beside the app.
- A build from source makes no update request. The updater is a build option that is off by default, and a source build does not include it.
- Installing a pack from a file makes no request. The app checks the pack's signature on your computer.
- The playground on this website is a separate thing and has its own paragraph in the [website privacy policy](/privacy).

Each service the app can reach has its own privacy policy, Hugging Face for the model download and the Rust project for the toolchain.

## Reporting a problem

Help, then Report a Problem, tells you what to send. You send it yourself, by email to [support@crystalwardenlabs.com](mailto:support@crystalwardenlabs.com), and you choose what to include. The app suggests your version, your computer's system and the app's log, and never your code. We use what you send only to answer you and fix the problem, and we keep the email for as long as the problem is open and then as ordinary correspondence.

## Purchases

Nothing is sold. The app and both packs are free.

## Your rights

You can delete everything the app holds, yourself, at any time, with Delete My Data. You can take a copy of your progress with Save Private Backup, and you can export your practice record with exactly the parts you choose. An exported record or a backup has left the app, so deleting your data in the app does not reach copies you made, and the export says so inside the file.

For anything we hold, which today is only the email you may have sent us, you can ask us to see, correct, delete or export it. Write to [hello@crystalwardenlabs.com](mailto:hello@crystalwardenlabs.com).

## Children

The app has no account and we receive nothing from it, so there is no information about any learner, child or adult, for us to hold.

## AI disclosure

The mentor is optional and off until you turn it on. It is an AI language model running on your computer. You can choose Qwen3-4B-Instruct-2507 from the Qwen team at Alibaba Cloud, OLMo 3 7B Instruct from the Allen Institute for AI, or on a computer with a graphics card of 24 GB or more Gemma 4 31B from Google DeepMind. All three are under Apache-2.0. The app names the model it serves. Its answers are labelled as AI generated and can be wrong. The [AI mentor page](/products/journeyman/ai) says what it does, what it must not be used for and how its text is marked.

## Changes

When this notice changes, the new version appears here with a new date. Questions go to [hello@crystalwardenlabs.com](mailto:hello@crystalwardenlabs.com).

Crystal Warden Supply Chain Labs LLC, doing business as Crystal Warden Labs.
