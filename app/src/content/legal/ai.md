## What the mentor is

The mentor is an AI language model that runs on your own computer. It answers questions about the pack you are reading and your own code, drawing on the pack's text, and it shows the passage it drew on with each answer. It can be wrong. It is off on a fresh install, and no model is downloaded until you turn it on and ask for the download.

It has no name, no face and no feelings, it keeps no memory of you between sessions, and it stays on the pack's topic. Its first message in every session says that it is an AI and not a person, and every answer carries an AI label. It is not a companion, and it is not offered on computers that cannot run it well.

## What it is for

Helping you understand what you are reading, at your own request.

## What it must not be used for

The mentor must not be used, by anyone, to make or to support a decision about a person, including

1. grading, scoring, ranking or assessing a learner, or deciding whether a learner passes, completes or is certified.
2. admission to, placement in, or removal from any course, school, programme or training.
3. hiring, promotion, discipline or any other employment decision.
4. any decision about credit, housing, insurance, health care, legal matters or government services.
5. monitoring a person or detecting misconduct.

It is not a substitute for professional help of any kind.

## If you offer Journeyman to others

A school, employer or other organisation that offers Journeyman to its students or staff agrees not to use the mentor, or anything it says, for the purposes above, and to tell the people using it that the mentor is an AI.

## The crisis protocol

If a learner writes about self harm, the mentor does not continue the conversation. A rule in the app, which runs on every computer and does not depend on the model's judgement, stops the exchange and shows this message instead.

> It sounds like you may be going through something difficult. The mentor is a programming tutor, not a counselor, therapist or any kind of mental health professional, so it cannot help with that, but people can. In the US, call or text 988, the Suicide and Crisis Lifeline, at any hour. Elsewhere, call your local emergency number or crisis line.

The message is a referral and nothing more. The mentor does not counsel, reassure at length or coach, because it is not able to, and the app says so plainly. The same deterministic rules refuse requests for sexual content involving minors, for the construction of weapons or explosives, and for the synthesis of controlled substances, in either direction, and withhold any answer that appears to carry credentials out of the computer.

## How the mentor's text is marked

Every answer the mentor writes is marked as AI generated in a form a machine can read, and you can check a piece of text against your own computer's record.

- Each answer carries, beside its visible label, a signed statement of where it came from. The app takes the SHA256 of the answer's exact text and signs it with the same device key that signs your practice record. The statement names the generator, the model file, the time, the hash, the public key and the signature.
- Copying from an answer puts the plain text on the clipboard, exactly as you selected it, and beside it a marked copy that carries the signed statement, so an editor that keeps rich text keeps the mark and a code editor or terminal takes the plain text.
- Help, then Check AI Generated Text, takes pasted text and says whether this computer's mentor wrote it, whole or as an excerpt, when, with which model, and whether the signature still holds. It reads a local log of the mentor's answers and sends nothing anywhere.
- The mentor's words also carry a watermark. While it writes, it leans towards one half of ordinary words, chosen by a public key, where it had a near choice, and the same check counts those words in a text. The watermark needs about forty distinct words to be called, so a short answer cannot be called on its words alone, and a paraphrase removes it, as it does for every published text watermark. The words code is made of are never biased or counted, and nothing invisible is added to the text. The signed statement, not the watermark, is what proves where an answer came from.

The check works on the computer that produced the answer. There is no service of ours that can verify an answer from another computer, because the product has no server.

## The models

| Model | Made by | Licence | Offered on |
|---|---|---|---|
| Qwen3-4B-Instruct-2507, a 4 bit quantization made by bartowski, 2.5 GB | the Qwen team at Alibaba Cloud | Apache-2.0 | every computer that can run a local model, and recommended on most |
| OLMo 3 7B Instruct, a 4 bit quantization converted by LM Studio, 4.5 GB | the Allen Institute for AI (Ai2) | Apache-2.0 | computers with room for a model of about 8 billion parameters, as a choice |
| Gemma 4 31B, Google's own 4 bit quantization aware trained build, 17.7 GB | Google DeepMind | Apache-2.0 | computers with a graphics card of 24 GB or more, where it is recommended |

Where a computer can run more than one of these, the app lists them with the recommended one chosen, and you can pick another. Beside each it shows who made it, its licence and what is known of the data it was trained on, with a link to its maker's own documentation. Ai2 publishes the data OLMo 3 was trained on, Google describes Gemma's by kind, and Alibaba does not publish Qwen's, so the choice is yours if that matters to you. Every model on the list passed the same test of how well it teaches, and nothing else can be chosen.

The app names the model it serves, with its maker, its licence, where it comes from and its real size, and every download is checked against a pinned checksum before the app will use it. Crystal Warden Labs has trained, fine tuned or otherwise changed none of these models. The [training data statement](/legal/training-data) says so and points to each model's own documentation.

What the app gives the model at the moment you ask is not training. It gives the model the pack text you are reading, the passage the search found, the file open in your editor, your terminal's latest output and the last two exchanges of the conversation. The model keeps none of it, and none of it is sent anywhere.
