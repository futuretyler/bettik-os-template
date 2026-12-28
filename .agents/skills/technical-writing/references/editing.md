# Edit a difficult passage

## Find the claim

Ask what the reader can do or know after reading the sentence. Replace claims such as "greatly improves reliability" with the observed result and its source. If evidence is missing, flag the gap. Keep estimates, proposals, and tested facts separate.

Cut phrases such as "in order to" when "to" is enough. Remove praise and repeated conclusions. Name the source of a claim or flag it for review. Keep the reason close to the action it explains.

## Check for a second meaning

Use a plain verb in the present tense. Give instructions as commands. Split a sentence that makes two points. Keep the articles and verbs that make the meaning clear. If a pronoun could refer to two things, repeat the name. Put "only" and "never" next to the words they limit.

Define unfamiliar terms once. Use one name for each thing. Preserve technical terms that have a precise meaning in the project. Copy flags, paths, identifiers, and literal output exactly. Use code formatting for them.

Use sentence case for headings. Link to the named destination. Keep steps in order and put alternatives in separate bullets. Remove decoration that hides the action or result.

## Check the evidence

Keep the command that reproduces a count. Preserve units, versions, exit codes, and the test environment. Do not extend a result to cases the test did not cover.

Consider this draft.

> As discussed, the successful local run of `git ls-files --error-unmatch README.md` with exit code `0` clearly proves that the file exists on disk.

The command checks the Git index. Revise the claim to match the check.

> In the local checkout, `git ls-files --error-unmatch README.md` exited with code `0`. Git tracks `README.md`. The check does not establish whether the file exists on disk.
