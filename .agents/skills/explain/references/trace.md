# Trace behavior, reasons and impact

Start with the part of the question that needs evidence. Stop as soon as the reader can check the answer.

## What happens

Follow one real input from the caller to its visible result. Include the boundary where ownership, identity, or state changes. Show the failure path when it explains the behavior. Cite the code that makes the decision and the check or observation that confirms the effect.

## Why it happens

Find the change that introduced the decision. Check the linked review, specification, or test for an explicit reason. Use only sources in scope. Check whether later work changed the constraint.

A diff that raises a timeout from 30 to 45 seconds proves the change. Without a measurement or recorded decision, the reason for 45 seconds is unknown. Label a plausible explanation as an inference.

## What else could break

Name the assumption that protects callers. Check what a symbol search can miss, such as persisted values, generated clients, retries, or a delayed event. Trace one plausible failure through an affected caller. Use a safe, focused check if the task permits it.

State the affected behavior and evidence. Separate confirmed effects from risks and name the cheapest way to check an open risk. For a read-only request, leave the implementation and its records unchanged.
