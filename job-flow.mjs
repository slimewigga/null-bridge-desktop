export async function handle(
  issue,
  job,
  db,
  api,
  execute,
  owner
) {
  const id = issue.id;

  const url = '/issues/' + issue.number;

  const comments = url + '/comments';

  const marker = 'NULL Bridge: RESULT | ' + id;

  let row = db.get(id);

  // Prevent automatic execution of interrupted jobs.
  if (row?.status === 'running') {
    return 'REVIEW';
  }

  if (!row && !job) {
    return 'SKIP';
  }

  // Check existing GitHub comments.
  const list = await api(
    comments + '?per_page=100'
  );

  // Stop safely when pagination is required.
  if (list.length >= 100) {
    return 'REVIEW';
  }

  const mine = list.filter(
    c => c.user?.login === owner
  );

  const publications = list.filter(c =>
    typeof c.body === 'string' &&
    (c.body === marker ||
     c.body.startsWith(marker + '\n'))
  );

  function exactPublication(current) {
    return publications.length === 1 &&
      publications[0].user?.login === owner &&
      publications[0].body ===
        marker + '\n\n' + current.result;
  }

  if (publications.length &&
      (!row || !exactPublication(row))) {
    return 'REVIEW';
  }

  if (!row) {
    // Protect jobs processed by previous versions.
    const previous = list.some(
      c => /^NULL Bridge: (STARTED|RESULT)/.test(c.body)
    );

    if (previous) {
      return 'REVIEW';
    }

    // Reserve the job before execution.
    if (!db.claim(id)) {
      return 'BUSY';
    }

    await api(comments, 'POST', {
      body:
        'NULL Bridge: STARTED | ' +
        job.model +
        ' | v0.2.0-dev.2'
    });

    // Execute the task.
    const result = await execute(job);

    // Save locally before publishing.
    db.save(id, result);

    row = db.get(id);
  }

  if (row.status === 'ready') {
    // Recover an unpublished result.
    if (!publications.length) {
      await api(comments, 'POST', {
        body: marker + '\n\n' + row.result
      });

      const confirmed = await api(
        comments + '?per_page=100'
      );

      if (!Array.isArray(confirmed) ||
          confirmed.length >= 100) {
        return 'REVIEW';
      }

      const matches = confirmed.filter(c =>
        typeof c.body === 'string' &&
        (c.body === marker ||
         c.body.startsWith(marker + '\n'))
      );

      if (matches.length !== 1 ||
          matches[0].user?.login !== owner ||
          matches[0].body !==
            marker + '\n\n' + row.result) {
        return 'REVIEW';
      }
    }

    db.published(id);

  } else if (!exactPublication(row)) {
    return 'REVIEW';
  }

  // Close the issue after publication.
  await api(url, 'PATCH', {
    state: 'closed'
  });

  return 'CLOSED';
}