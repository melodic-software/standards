# CodeQL scan configuration

GitHub's [default setup](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/manage-your-configuration/edit-default-setup) runs the CodeQL scan in every active public repository. [`codeql-config.yaml`](codeql-config.yaml) is the shared configuration of that scan. Change it here, not in a copy.

- Default setup reads the file where the GitHub property `github-codeql-config-file` has the value `remote=melodic-software/standards@main:components/codeql-scan/codeql-config.yaml`. Set it in `github-iac`, for the organization or for one repository. If you move or rename the file, change the value too.
- A change on `main` applies from the next scan of a repository.
- Paths in `paths-ignore` are not scanned, so a mistake in a test file is not reported.
- Private repositories do not use this file, because code scanning is a paid feature there. They run [`security-scan`](../security-scan/README.md).
