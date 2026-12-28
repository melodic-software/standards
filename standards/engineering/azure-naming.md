# Azure resource naming and tagging

How Melodic Software names and tags Azure resources. Every rule below either cites its source or is labeled judgment. This file states the rule and the organization's token values; the code that declares the resources in each repository is the list of what exists and what it is called, and it states any deviation beside the name.

## Tokens

| Token | Value |
|---|---|
| `<org>` | `melo` |
| `<env>` | `prod`, `dev` or `test` |
| `<region>` | `usc` (Central US), `use2` (East US 2); used only once the estate spans a second region |
| `<nnn>` | a three-digit instance suffix, starting at `001` |
| `<workload>` | what the resource is for |
| `<class>` | the isolation class of the secrets a key vault holds |

## Patterns by resource type

| Resource type | Pattern | Example |
|---|---|---|
| Subscription display name | `Melodic Software` | |
| Resource group | `rg-<workload>-<env>` | `rg-billing-prod` |
| Key vault | `kv-melo-<class>-<env>` | `kv-melo-billing-prod` |
| Log Analytics workspace | `log-<workload>-<env>` | `log-billing-prod` |
| Storage account | `stmelo<workload>` or `stmelo<workload><nnn>` | `stmeloreports001` |
| Blob container | `<workload>` or `<workload>-<nnn>` | `invoices` |
| Service principal | `sp-<workload>-<env>` | `sp-billing-prod` |

The example workloads are illustrative, not resources that exist.

Before creating a resource, check the name against the type's current uniqueness scope, length and
character set in Microsoft's
[naming rules and restrictions](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/resource-name-rules).
Those limits are Azure's to change, so this file does not copy them. For a subscription display
name, use a plain ASCII phrase (judgment).

The abbreviations `rg`, `kv`, `log`, `st` come from Microsoft's
[abbreviation list](https://learn.microsoft.com/en-us/azure/cloud-adoption-framework/ready/azure-best-practices/resource-abbreviations).
They are bare tokens; the hyphen comes from the delimiter rule below, not from the abbreviation.
The patterns for a subscription, a blob container and a service principal are judgment. A service
principal's display name need not be unique, so it carries no `melo` token.

### The hyphen rule

Use a hyphen between naming components wherever the resource type permits one, and nothing where it
does not, as Microsoft's [naming guidance](https://learn.microsoft.com/en-us/azure/cloud-adoption-framework/ready/azure-best-practices/resource-naming)
advises. That is why a storage account name runs the components together.

### The organization token

`melo` appears only inside names that must be globally unique, which for these types means key
vaults and storage accounts. Names scoped to the subscription or to a parent resource already have
uniqueness and the token only spends characters. That the token buys nothing on a
subscription-scoped name is judgment.

### No personal tokens

No name carries a person's name or initials. Microsoft's
[naming guidance](https://learn.microsoft.com/en-us/azure/cloud-adoption-framework/ready/azure-best-practices/resource-naming)
asks the same for names and for tags. Most of these types cannot be renamed (see name permanence
below), so an initial outlives the person's involvement.

### Environment tokens

`prod`, `dev`, `test`, one of the three, spelled out that way. Use the token only where the
environment it names is real. A `dev` token asserts a `prod` sibling; if no sibling exists, the
token describes the estate falsely. A resource that production depends on is `prod`, whatever it
was created as. Judgment.

Storage account names omit the environment token, as Microsoft's own
[storage example](https://learn.microsoft.com/en-us/azure/cloud-adoption-framework/ready/azure-best-practices/resource-naming#storage) does.
Applying that exception rather than forcing consistency is judgment.

### Region tokens

While the estate is single-region, no name carries a region token. When a second region arrives,
take short names from the Azure Naming Tool's
[`resourcelocations.json`](https://github.com/Azure/AzureNamingTool/blob/main/src/repository/resourcelocations.json),
where the two region tokens in the table above come from. The common community family, which writes
the same two regions `cus` and `eus2`, is rejected. Both families look obviously correct to
different readers, so the only defense is picking one in advance and writing down which. Judgment.

In a multi-region estate, a resource created in a second region appends `-<region>` after `<env>`
(for example `rg-billing-prod-use2`), and only on types that permit a hyphen. Existing names stay
as they are, since most of these types cannot be renamed (see name permanence below), and the
`region` tag stays the authoritative record of where every resource lives. Judgment.

### Instance suffixes

Add `<nnn>` only where a second instance of the same resource is plausible. A suffix on a singleton
is a promise the estate never keeps. Judgment.

### Name permanence

Put in the name only what will never change about the resource, and put everything else in a tag, as
Microsoft's [naming guidance](https://learn.microsoft.com/en-us/azure/cloud-adoption-framework/ready/azure-best-practices/resource-naming)
advises. This is the affirmative reason a single-region estate keeps the region in the `region` tag
rather than in the name, and it matters because, as that page says, most names cannot change later.
A service principal's display name can change, so bind callers and role assignments to its
[application ID or object ID](https://learn.microsoft.com/en-us/graph/api/resources/application),
never to the name. Before reusing the name of a deleted key vault, read how
[soft delete](https://learn.microsoft.com/en-us/azure/key-vault/general/soft-delete-overview) holds
it.

## The isolation-class rule

A key vault's workload token names the **isolation class** of the secrets it holds, not one reader
and not the bare fact that it holds secrets: `kv-melo-<class>-<env>`, never
`kv-melo-secrets-<env>`. A vault obviously holds secrets, so `secrets` as a token tells a reader
nothing. An isolation class is a set of secrets that every reader granted the vault may see, so the
vault is the access boundary that Microsoft's
[key vault guidance](https://learn.microsoft.com/en-us/azure/key-vault/general/secure-key-vault)
describes.

- Readers get roles per vault, which is per class. A reader is granted a vault only when it may
  read every secret in it.
- A class splits when a reader needs part of it: move the part that reader may not see into a vault
  of its own rather than granting the reader the whole vault.
- Readers that need the same class share its vault; a class is not split per reader.
- An existing vault's token is read as its class name. Key vaults cannot be renamed (see name
  permanence above), so a vault named for its first reader keeps that name, and its class is what
  that reader may see.

Naming the class rather than the reader is judgment: that guidance draws the boundary by what
a reader may access, and a vault named for one reader misleads once a second reader with the same
access shares it.

A split costs configuration effort. Whether it also costs money is on the
[pricing page](https://azure.microsoft.com/en-us/pricing/details/key-vault/); read it before
splitting a vault.

The one documented exception is a resource group whose job is lifecycle co-location of several
vaults. A resource group groups by shared lifecycle, not by classification, so such a group names
the plane it serves rather than any one class
(<https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/overview>).

## The nonsecret-placement rule

A value's home is decided by who consumes it, not by how sensitive it feels. A nonsecret is
information whose leak does not jeopardize the workload's security posture; do not treat it like a
secret ([guidance](https://learn.microsoft.com/en-us/azure/well-architected/security/application-secrets)).

| Value type | Home | Reason | Source |
|---|---|---|---|
| Public identifier consumed by CI | Organization-level Actions variable, read as `vars.*` | The issuer's own instruction is to store an application's client ID as a configuration variable and only its private key as a secret | <https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/making-authenticated-api-requests-with-a-github-app-in-a-github-actions-workflow> |
| Public identifier consumed by infrastructure code | Plain committed key in the stack configuration file | Stack configuration files are meant to be committed, and encryption is opt-in per value rather than the default | <https://www.pulumi.com/docs/iac/concepts/secrets/> |
| Public identifier consumed by a workstation tool | Committed structured-data file in the dotfiles repository | Static data files cannot be templates, so they cannot route through a secret resolver, which makes them the correct side of the boundary for identifiers | <https://www.chezmoi.io/reference/special-files/chezmoidata-format/> |
| Runtime feature flag or runtime application setting | A configuration service, once a runtime reader exists | Every capability a configuration service charges for presumes an application reading settings at run time; without one it is a paid indirection with a manual write path | <https://learn.microsoft.com/en-us/azure/azure-app-configuration/overview> |
| A true secret | Key vault, in the vault for its isolation class | The vault is the security boundary and the place access control is assigned | <https://learn.microsoft.com/en-us/azure/key-vault/general/secure-key-vault> |

Moving a nonsecret out of a vault is a tidiness decision rather than a compliance one. Judgment.

## The fleet rule

Device hostnames never become Azure resource-name tokens. A hostname names a directory device
object, not an Azure resource: devices are Microsoft Entra device objects reached through Graph,
and they do not appear in Azure's resource taxonomy at all
(<https://learn.microsoft.com/en-us/entra/identity/devices/overview>). A hostname inside a resource
name invites a reader to go looking for that machine in the portal, where it does not exist.
Judgment. A hostname may still appear inside a secret's object name, where the secret is genuinely
about that host.

## Tags

Seven tags, on every resource group and every resource that supports tags. Blob containers do not
support Azure Resource Manager tags (container metadata is a separate facility), so a container is
covered by its storage account's tags
(<https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/tag-support>).

| Tag | Value |
|---|---|
| `workload` | the workload token from the name |
| `env` | `prod`, `dev` or `test`; `shared` on a resource that serves more than one environment |
| `region` | the full region name the resource is deployed to |
| `owner` | a role string, never a person and never a person's address |
| `purpose` | one phrase saying what the resource is for |
| `status` | lifecycle state, such as `active` |
| `repo` | the URL of the repository that governs the resource |

Sources and judgment calls:

- The `region` tag: Microsoft recommends tags that indicate region, and the name-permanence rule
  above is why the region lives here rather than in the name
  (<https://learn.microsoft.com/en-us/azure/cloud-adoption-framework/ready/azure-best-practices/resource-naming>).
- `owner` as a role string is a deliberate deviation from common practice, which prescribes an
  address. The personal-information ban under [No personal tokens](#no-personal-tokens)
  covers tags explicitly. That the ban overrides the practice is judgment, not a sourced claim.
- `env` = `shared` keeps an environment-neutral resource from being tagged with an environment it
  does not belong to, the same reason the environment token appears only where the environment is
  real. Judgment.
- This set is a floor chosen here rather than a published standard. Judgment.

## Adoption and change

A repository that creates Azure resources links here from the code that declares them, and states
any deviation beside the declared name with its reason and revisit trigger. It does
not restate these rules ([reference-dont-duplicate.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/reference-dont-duplicate.md)). A change here
applies to resources created after it and never obliges renaming an existing resource, since most
of these types cannot be renamed.

## Related

- [naming.md](https://github.com/melodic-software/standards/blob/main/standards/engineering/naming.md): the general naming discipline; this file specializes it for Azure
  resource names, where length limits and Microsoft's published abbreviations shape the tokens.
