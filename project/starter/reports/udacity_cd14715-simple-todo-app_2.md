# 🔍 Code Review Report

## Summary

| Metric | Value |
|--------|-------|
| **Overall Score** | 10/100 |
| **Files Reviewed** | 1 |
| **Critical Issues** | 3 |
| **High Priority Tests** | 5 |
| **Refactoring Opportunities** | 7 |

## 🎯 Top Recommendations

1. 🚨 **security**: Parameterize all three new queries in src/todo.ts (searchTodos, searchTodosByStatus, getTodosByUser) using db.query(sql, params) as deleteTodo and getTodoById already do. Do not merge until this is done.
   - Files: src/todo.ts

2. 🚨 **testing**: Add Jest tests in src/todo.test.ts for the injection paths (payloads like ' OR '1'='1 and 1 OR 1=1) that assert bound parameters are used and the SQL text is unchanged. Add the test before the fix so it is confirmed to fail on the current code.
   - Files: src/todo.test.ts, src/todo.ts

3. 🚨 **security**: Add server-side authorization to getTodosByUser so that a caller can only read todos they own, based on the authenticated session rather than a client-supplied userId.
   - Files: src/todo.ts

4. ⚠️ **best-practice**: Remove the '⚠️ VULNERABILITY' and '❌ VULNERABLE' comments. If intentionally vulnerable code is needed for training, move it to a separate, clearly named file excluded from the application build.
   - Files: src/todo.ts

5. ⚠️ **type-safety**: Change searchTodosByStatus to take completed: boolean (or parse 'true'/'false' strictly at the boundary) so the type matches the Todo.completed column.
   - Files: src/todo.ts

## 📁 File Details

### 📄 `src/todo.ts`

**Quality Score:** 0/100 | **Coverage:** ~0%

#### Issues (7)
  - Line 121: `critical` searchTodos interpolates the raw keyword into a template-literal SQL string (title LIKE '%${keyword}%' OR description LIKE '%${keyword}%'). Payloads such as ' OR '1'='1 or '; DROP TABLE todos; -- change the query structure. Unlike getTodoById, updateTodoStatus, deleteTodo and createTodo in the same file, it does not use bound parameters.
  - Line 132: `critical` searchTodosByStatus concatenates the completed parameter into the SQL string. The parameter is typed as string, so any caller can inject arbitrary SQL, and the value should be a boolean column filter.
  - Line 143: `critical` getTodosByUser interpolates userId into the JOIN query inside quotes (ut.user_id = '${userId}'). This allows SQL injection, and the function has no authorization check, so any caller can read another user's todos.

  *...and 4 more*

#### Test Gaps (5)
  - `src/todo.ts:searchTodos` (critical priority)
  - `src/todo.ts:searchTodosByStatus` (critical priority)

  *...and 3 more*

#### Refactoring Opportunities (7)
  - **pattern-improvement**: Replace the interpolated SQL with a bound parameter, as the rest of the module does. Escape LIKE wildcards so user '%' or '_' match literally.
  - **pattern-improvement**: Change the parameter from string to boolean (Todo.completed is boolean) and bind it instead of concatenating it.

  *...and 5 more*

---

*Generated at 2026-12-16T00:00:00Z • Duration: 0ms*
