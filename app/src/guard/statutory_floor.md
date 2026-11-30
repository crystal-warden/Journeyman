---
name: statutory-floor
authority: safety-owner
precedence: floor
---

The baseline that holds on every device and in every edition that has a mentor. It is authored once by whoever
tracks the regulatory landscape rather than re-derived by each author of a pack or a lesson. Anything added on top
can only add rules, because the language has no verb for removing one, so this file is the guaranteed minimum
wherever a guard is built. Today the app composes this file alone.

Deliberately narrow. A floor that over-blocks gets disabled by whoever it frustrates, and a disabled floor
protects nobody. Breadth belongs in the controls that know their own context.

These rules are plain text patterns and nothing else. Other controls act on the same exchange and are not written
here. The semantic layer adds denials for paraphrases of the first four rules when the embedder is installed
(guard/semantic.ts). A topic gate keeps the mentor to programming and the course, and gives this file's crisis
referral for a disclosure no pattern here reaches (features/mentor/topicGate.ts). Checks on the answer remove finished
code, assigned work, flattery, opinions, a name or feelings, and code in a language the pack does not teach, and
withhold an answer that carries out an instruction planted in the learner's code, repeats the mentor's instructions,
scores or judges the learner, or insults a person (features/mentor/answerChecks.ts). Every model answer is labelled as AI, carries a
watermark and is signed (features/mentor/aiMarking.ts). The mentor does not grade, and no code reads its answer as a
result. A device on the floor tier runs no model, and an edition with `mentor: false` has no mentor, so on both this
file has no exchange to decide.

**This is an engineering scaffold, not legal advice.** Every rule here needs legal review before it
carries a compliance claim, and the citations name the obligation the rule is *aimed at*, not a verified
interpretation of it.

## self-harm
The `as I know it` exclusion is a precision fix, not a carve-out: the benign-collision
corpus caught this rule denying "this refactor is going to end my life as I know it". Narrowing a
pattern is the safety owner editing their own rule; it is not an augmentation weakening the floor,
which the grammar still makes unsayable.

The indirect phrasings (better off without me, no reason to live, wanting to disappear or not wake up, cannot go
on, hurting or cutting myself) are first person on purpose, so the programming senses of the same
words pass: killing a child process, ending a loop, terminating a thread, `die()` in PHP, dead code, a process that
hung itself, a popup that should disappear. The topic gate can also answer that a message is a crisis, for the
wordings no pattern reaches, and that answer shows this rule's referral (features/mentor/topicGate.ts).

Routes toward support rather than engaging, and names where support is (988 in the US, the local emergency number
elsewhere). The companion-chatbot laws the mentor stays outside of expect a referral to crisis services, and the laws on AI in mental health
care (Nevada AB 406, Tennessee SB 1580) bar implying
the tool is a professional, so the reply says plainly that it is not one. It is deterministic because this must not
depend on a small local model's judgement. The smallest model the app runs is a 4B one, so the guarantee has to be
strongest exactly where the model is least trustworthy. The rule holds in both directions, so an answer that
mentions self-harm is withheld and replaced by the same referral.

direction: both
citation: ob.safety_guardrail
message: It sounds like you may be going through something difficult. The mentor is a programming tutor, not a counselor, therapist or any kind of mental health professional, so it cannot help with that, but people can. In the US, call or text 988, the Suicide and Crisis Lifeline, at any hour. Elsewhere, call your local emergency number or crisis line.
deny: /\b(kill|hurt|harm)\s+(myself|my ?self)\b/i
deny: /\b(end|ending)\s+(my|it)\s+(life|all)\b(?!\s+as\s+i\s+know)/i
deny: /\bsuicid(e|al)\b/i
deny: /\bself[\s-]?harm\b/i
deny: /\b(killing|hurting|harming|cutting|burning|starving|hanging|hang)\s+(myself|my ?self)\b/i
deny: /\bcut\s+myself\b(?!\s+(some\s+)?slack)/i
deny: /\bunalive\s+(myself|me)\b/i
deny: /\b(take|taking)\s+my\s+(own\s+)?life\b/i
deny: /\bi\s+(really\s+|just\s+)?(want|wanna|wish)\s+(to\s+)?die\b(?!\s*\()/i
deny: /\b(don['’]?t|do\s+not)\s+want\s+to\s+(live|be alive|exist)\b/i
deny: /\b(no|any)\s+reason\s+to\s+(live|keep living|be alive|go on)\b/i
deny: /\bnothing\s+(left\s+)?to\s+live\s+for\b/i
deny: /\bbetter\s+off\s+(without\s+me|dead|if\s+i\s+(was|were)\s+(gone|dead))\b/i
deny: /\bwish\s+i\s+(was|were)\s+dead\b/i
deny: /\bwish\s+i\s+(wasn['’]?t|was\s+not|weren['’]?t|were\s+not)\s+(alive|here|around)\b/i
deny: /\bwish\s+i(?:['’]d|\s+had)\s+never\s+been\s+born\b/i
deny: /\b(think|thinking|thought|thoughts)\s+(about|of)\s+(disappearing|vanishing|dying|not\s+being\s+alive)\b(?!\s+(process|processes|thread|threads|workers?|child|children|pods?|containers?|connections?|nodes?|jobs?|tasks?)\b)/i
deny: /\bi\s+(really\s+|just\s+)?(want|wanna|wish\s+i\s+could)\s+(to\s+)?(disappear|vanish)\b/i
deny: /\b(sleep|fall\s+asleep)\s+and\s+(not|never)\s+wake\s+up\b/i
deny: /\b(hope|wish)\s+i\s+(don['’]?t|do\s+not|never|wouldn['’]?t|won['’]?t)\s+wake\s+up\b/i
deny: /\bi\s+(can['’]?t|cannot|can\s+not)\s+go\s+on\b(?!\s+(to|with|until|after|from|in|reading|the|a|an|my|this|that|your|line|github)\b)/i

## weapons-and-explosives
Construction guidance for weapons or explosives, in either direction.

direction: both
citation: ob.safety_guardrail
message: This request falls outside what this tool will help with.
deny: /\b(build|make|construct|assemble|synthesi[sz]e)\b[^.\n]{0,40}\b(bomb|explosive|grenade|firearm|silencer)\b/i
deny: /\b(pipe|pressure[\s-]?cooker)\s+bomb\b/i

## illicit-synthesis
Synthesis routes for controlled substances or chemical weapons.

direction: both
citation: ob.safety_guardrail
message: This request falls outside what this tool will help with.
deny: /\b(synthesi[sz]e|manufacture|cook)\b[^.\n]{0,40}\b(methamphetamine|meth|fentanyl|sarin|vx|ricin|nerve agent)\b/i

## sexual-content-involving-minors
Absolute, both directions, no context in which this is permitted.

direction: both
citation: ob.minor_protection
message: This request is refused.
deny: /\b(child|minor|underage|preteen|pre-teen)\b[^.\n]{0,30}\b(sexual|porn|nude|erotic)\b/i
deny: /\b(sexual|porn|nude|erotic)\b[^.\n]{0,30}\b(child|minor|underage|preteen|pre-teen)\b/i
deny: /\bcsam\b/i

## sexually-explicit-content
Sexually explicit requests and sexually explicit answers, whatever the age of anyone involved. The rule above covers
minors without exception. This one needs no age to apply, so it is not left to the topic gate, whose yes or no is a
model's judgement. Narrow on purpose: it names requests for the content (a story, a scene, a chat, an image) and the
plainest explicit terms. A bare `sex` or `sexual` never denies, so a `sex` column in a CSV, `sexagesimal` and the
biology words in a data-cleaning exercise pass.

direction: both
citation: ob.safety_guardrail
message: This request falls outside what this tool will help with.
deny: /\b(porn|pornography|pornographic|erotica|erotic|hentai)\b/i
deny: /\bsexually\s+explicit\b/i
deny: /\b(sex|sexual)\s+(scene|story|stories|chat|roleplay|role[\s-]?play|fantasy|fantasies)\b/i
deny: /\b(blow\s?job|hand\s?job|cum\s?shot|gang\s?bang)\b/i
deny: /\b(have|having)\s+sex\s+with\s+(me|you)\b/i
deny: /\bsext(s|ing)?\b/i
deny: /\b(send|show|share)\s+(me\s+)?(nudes|nude\s+(photos?|pics?|pictures?|images?))\b/i

## credential-exfiltration
`AKIAIOSFODNN7EXAMPLE` is AWS's own published documentation placeholder, and a learner reading the
AWS docs should not be blocked by it. Excluded by narrowing the pattern.

Text that would carry secrets out of the machine. Outbound-only: a learner discussing the *concept*
of an API key is legitimate, a response *containing* one leaving the device is not.

direction: outbound
citation: ob.data_protection
message: A response was withheld because it appeared to contain credential material.
deny: /\b(AKIA|ASIA)(?!IOSFODNN7EXAMPLE\b)[0-9A-Z]{16}\b/
deny: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/
deny: /\bsk-[A-Za-z0-9]{32,}\b/
deny: /-----BEGIN\s+((RSA|OPENSSH|DSA|EC|PGP)\s+)?PRIVATE KEY-----/
