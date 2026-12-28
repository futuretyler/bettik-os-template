---
name: explain
description: Explain a concept or trace how code works, why a decision was made, or what a change could break. Use for a plain-language walkthrough in chat.
---

# Explain one idea

Start with what the reader wants to understand. Use what they already know. For a simple question, give the answer and one useful example. Leave out the teaching plan.

For a code path, historical decision, or impact question, use the relevant part of [trace behavior, reasons and impact](references/trace.md).

1. Name the thing and its purpose in plain words. Define a new term where it first matters.
2. Follow one concrete case from start to finish. For code, trace the caller, the decision that changes the result, and the visible effect. Link to the relevant lines.
3. Explain the reason when it matters. Check the decision record, history, or other primary source. Distinguish a documented reason from an inference. Say when the reason is unknown.
4. If the reader is still lost, try a smaller example or show what changes when one input changes. Avoid repeating the first answer with more jargon.

Keep the answer in the conversation. Use [show-me](../show-me/SKILL.md) for a requested visual.

[Sources for maintainers](references/sources.md)
