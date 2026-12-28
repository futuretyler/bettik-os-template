# Sketch the structure

Use the reader's entry point. Keep only the steps, boundaries, and state that explain the result. Label illustrative code as an example.

| Question | View |
|---|---|
| What changed in the behavior? | A small diff of the affected branch |
| Who calls what? | A call tree or a sequence diagram with a return path |
| Who owns the state? | A component tree with the state beside its owner |
| Where did the responsibility move? | A shallow file tree with one purpose per branch |
| What crosses a boundary? | The relevant fields, types, and relationships in a request, response, or schema |

For a small change, include enough unchanged context to locate it. This example shows when the caller can skip a write.

```diff
 save(draft)
+  if draft == stored
+    return unchanged
   write(draft)
   return saved
```

When most of the shape is new, show it in full. For example, this component owns the draft while a child edits it.

```text
 EditorPage [draft]
   TextField [onEdit]
   SaveButton [onSave]
```

For a pull request, use a fenced sketch or a diagram the host renders. Keep the caption close. A reviewer should be able to follow the change without opening a separate page.
