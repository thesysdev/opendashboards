"use client";

import { ExternalLinkIcon, Loader2Icon, TriangleAlertIcon, UploadIcon } from "lucide-react";
import { usePathname } from "next/navigation";
import { Fragment, useEffect, useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";

import {
  addConnectionWithSignInAction,
  createConnectionAction,
  personalSignInsAction,
  replaceCredentialAction,
  signInToConnectionAction,
} from "@/app/(app)/connections/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ConnectWith, Prefill } from "@/lib/connections/prefill";
import { connectionNameSchema } from "@/lib/connections/schemas";
import { MCP_SERVICES, type McpServiceKey } from "@/lib/sources/mcp/services";

import { CertificateCheckField } from "./certificate-check-field";
import { showConnectionWarnings } from "./connection-feedback";
import type { SecretMode } from "./connection-form-dialog";
import { PrefillNote } from "./prefill-note";
import { mcpPresetForm, SOURCE_FORMS, type FieldSpec } from "./source-forms";
import { useWorkspaceId } from "@/lib/apps/use-workspace";

export type FormSourceType = keyof typeof SOURCE_FORMS;

type Props = {
  type: FormSourceType;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  secretMode: SecretMode;
  /** With type "mcp": a known server from the catalog, whose endpoint is fixed. */
  service?: McpServiceKey;
} & (
  | { mode: "create"; prefill?: Prefill; /** Called with the new connection's id once it's saved. */ onCreated?: (id: string) => void }
  | { mode: "replace"; connection: { id: string; name: string }; /** Called once the new key or password is saved. */ onSaved?: () => void }
);

/** Adds a MySQL, ClickHouse or BigQuery connection, or replaces its password or key. */
export function SourceFormDialog(props: Props) {
  const orgId = useWorkspaceId();
  // Asked for by an agent: back to its page after signing in, which then says it's done. Otherwise to Data Connections.
  const pathname = usePathname();
  const returnTo = pathname.includes("/handoff/") ? pathname : undefined;
  const { type, open, onOpenChange, secretMode, service } = props;
  const replacing = props.mode === "replace";
  const prefill = props.mode === "create" ? props.prefill : undefined;
  const spec = service && type === "mcp" && !replacing ? mcpPresetForm(MCP_SERVICES[service]) : SOURCE_FORMS[type];
  const allFields = replacing ? [spec.credential] : [...spec.fields, spec.credential];
  // MCP servers: sign in with OAuth (the server's own page), or an API key, as the server allows, or neither for a public one.
  const authOptions: readonly ConnectWith[] = spec.oauth && !replacing ? spec.oauth.options : ["key"];
  const [auth, setAuth] = useState<ConnectWith>(prefill?.auth ?? authOptions[0]);
  const signingIn = auth === "oauth";
  // A sign-in's kind, fixed once added: everyone signs in themselves, or everyone runs as whoever signs in now.
  const [sharing, setSharing] = useState<"personal" | "org">("personal");
  const fields = auth !== "key" ? allFields.filter((field) => !field.keyOnly && field !== spec.credential) : allFields;
  // The workspace's personal connections of this source, to offer signing in to one of them instead.
  // MCP servers join theirs on their own, until they sign in through the shared flow.
  const offersExisting = open && !replacing && signingIn && type !== "mcp";
  const [existing, setExisting] = useState<PersonalSignIn[]>([]);
  const choosing = offersExisting && sharing === "personal" && existing.length > 0;

  const initial = (): Record<string, string> => ({
    ...Object.fromEntries(allFields.map((field) => [field.name, field.initial ?? ""])),
    ...prefill?.settings,
    ...(prefill?.name && { name: prefill.name }),
  });
  // Where the cursor starts: past what an agent filled in, at the first thing it left out, or else the key.
  const missing = () => fields.find((field) => !field.optional && !initial()[field.name]) ?? fields.find((field) => field === spec.credential);
  const startAt = (replacing ? spec.credential : prefill ? missing() : fields[0])?.name;
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [pasted, setPasted] = useState("");
  const [pasteNote, setPasteNote] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string | undefined>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const baseId = useId();
  const id = (name: string) => `${baseId}-${name}`;
  const storageMissing = secretMode === "unconfigured";

  useEffect(() => {
    if (!offersExisting) return;
    let current = true;
    void personalSignInsAction({ orgId, type }).then((result) => {
      if (!current || !result.ok) return;
      setExisting(result.data);
      // Pre-filled with a name that's taken: suggest the next free one.
      const taken = result.data.map((connection) => connection.name);
      setValues((values) => ({ ...values, name: freeName(values.name ?? "", taken) }));
    });
    return () => {
      current = false;
    };
  }, [offersExisting, orgId, type]);

  function reset() {
    setValues(initial());
    setAuth(prefill?.auth ?? authOptions[0]);
    setSharing("personal");
    setExisting([]);
    setPasted("");
    setPasteNote(null);
    setFieldErrors({});
    setFormError(null);
  }

  function update(name: string, value: string) {
    setValues((current) => ({ ...current, [name]: value, ...spec.derive?.(name, value, current) }));
    setFieldErrors((current) => ({ ...current, [name]: undefined }));
    setFormError(null);
  }

  function applyPaste(text: string) {
    setPasted(text);
    if (!spec.paste || !text.trim()) return setPasteNote(null);
    const parsed = spec.paste.parse(text);
    if (!parsed) return setPasteNote("That isn't a connection string OpenDashboards recognizes.");
    setValues((current) => {
      const next = { ...current, ...Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v)])) };
      // The string carries everything but a name: suggest one, so pasting alone is enough to test.
      if (!current.name?.trim() && next.database?.trim()) next.name = next.database.trim();
      return next;
    });
    setFieldErrors({});
    setPasteNote("Filled in the fields below. Check them, then test.");
  }

  /** The new connection to sign in for: its source and name, and for an MCP server, which one (a known one, or by its URL). */
  function signInRequest() {
    const connection = { orgId, type, name: values.name ?? "", sharing, returnTo };
    if (type !== "mcp") {
      // The source's own settings the form asked for, such as a GA4 property: the sign-in only adds who signs in.
      const settings = Object.fromEntries(
        fields.filter((field) => field.name !== "name").map((field) => [field.name, values[field.name] ?? ""]),
      );
      return { ...settings, ...connection };
    }
    return service ? { ...connection, service } : { ...connection, url: values.url ?? "" };
  }

  /** The new connection to save, with its key or password, or none for a public server. */
  function newConnection() {
    const name = values.name ?? "";
    if (auth === "none") return { orgId, type, name, url: values.url ?? "", apiKey: "" };
    return service ? { orgId, type, name, apiKey: values.apiKey ?? "", service } : { orgId, type, ...values };
  }

  /** OAuth instead of a key: the server's own sign-in page, then back to Data Connections. */
  function signIn() {
    startTransition(async () => {
      const result = await addConnectionWithSignInAction(signInRequest());
      if (!result.ok) {
        // Each result replaces the last one's message: a stale error under a field would contradict it.
        if (result.error.field && fields.some((field) => field.name === result.error.field)) {
          setFieldErrors({ [result.error.field]: result.error.message });
          setFormError(null);
        } else {
          setFieldErrors({});
          setFormError(result.error.message);
        }
        return;
      }
      // The workspace already has this MCP server, with everyone signing in: this signs in to that one.
      if (result.data.existing) {
        toast.info(`This is already here as ${result.data.existing}. Signing you in to it.`);
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      window.location.assign(result.data.authorizationUrl);
    });
  }

  /** Signs in to one of the workspace's connections instead of adding another. */
  function signInTo(connectionId: string) {
    startTransition(async () => {
      const result = await signInToConnectionAction({ orgId, connectionId, returnTo });
      if (!result.ok) return setFormError(result.error.message);
      window.location.assign(result.data.authorizationUrl);
    });
  }

  /**
   * The server's own checks, run here first, so every problem shows at once
   * and a slip doesn't cost a round trip. The server still checks everything.
   */
  function validate(): Record<string, string> {
    const errors: Record<string, string> = {};
    // An empty required field reads better as "is required" than as a format complaint.
    for (const field of fields) {
      if (!field.optional && field.kind !== "ssl" && !(values[field.name] ?? "").trim()) {
        errors[field.name] = field.name === "name" ? "Enter a name." : `${field.label} is required.`;
      }
    }
    // Only a key is checked: signing in sends none, and a public server takes none.
    if (auth === "key") {
      const credential = spec.schemas.credential.safeParse(values[spec.credential.name] ?? "");
      if (!credential.success) errors[spec.credential.name] ??= credential.error.issues[0]?.message ?? "Check this field.";
    }
    if (replacing) return errors;
    const name = connectionNameSchema.safeParse(values.name ?? "");
    if (!name.success) errors.name ??= name.error.issues[0]?.message ?? "Enter a name.";
    else if (choosing && existing.some((connection) => sameName(connection.name, name.data))) {
      errors.name ??= `There's already one called ${name.data}. Sign in to it above, or pick another name.`;
    }
    const { name: _name, [spec.credential.name]: _credential, ...settings } = values;
    // A known MCP server's endpoint comes from its preset, as it does on the server.
    const config = spec.schemas.config.safeParse(service ? { ...settings, service } : settings);
    if (!config.success) {
      for (const issue of config.error.issues) {
        const field = issue.path[0];
        if (typeof field === "string" && fields.some((candidate) => candidate.name === field)) errors[field] ??= issue.message;
      }
    }
    return errors;
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const errors = validate();
    if (Object.keys(errors).length) {
      setFormError(null);
      return setFieldErrors(errors);
    }
    if (signingIn) return signIn();
    startTransition(async () => {
      const result =
        props.mode === "replace"
          ? await replaceCredentialAction({ id: props.connection.id, credential: values[spec.credential.name] ?? "" })
          : await createConnectionAction(newConnection());

      if (result.ok) {
        toast.success(replacing ? "Saved" : `Connected to ${(values.name ?? "").trim()}`);
        const data = result.data as { id?: unknown; warnings?: Parameters<typeof showConnectionWarnings>[0] } | undefined;
        showConnectionWarnings(data?.warnings);
        onOpenChange(false);
        reset();
        if (props.mode === "replace") props.onSaved?.();
        if (props.mode === "create" && typeof data?.id === "string") props.onCreated?.(data.id);
        return;
      }
      // Each result replaces the last one's message: a stale error under a field would contradict it.
      if (result.error.field && fields.some((field) => field.name === result.error.field)) {
        setFieldErrors({ [result.error.field]: result.error.message });
        setFormError(null);
      } else {
        setFieldErrors({});
        setFormError(result.error.message);
      }
    });
  }

  const renderField = (field: FieldSpec) => {
    const error = fieldErrors[field.name];
    if (field.kind === "ssl") {
      return (
        <CertificateCheckField
          key={field.name}
          value={values[field.name] === "require" ? "require" : "verify-full"}
          onChange={(mode) => update(field.name, mode)}
          error={error}
        />
      );
    }
    return (
      <Field key={field.name} data-invalid={!!error || undefined}>
        <FieldLabel htmlFor={id(field.name)}>{field.label}</FieldLabel>
        {field.kind === "textarea" ? (
          <TextareaWithFile field={field} id={id(field.name)} value={values[field.name] ?? ""} invalid={!!error} autoFocus={field.name === startAt} onChange={(value) => update(field.name, value)} />
        ) : (
          <Input
            id={id(field.name)}
            type={field.kind === "password" ? "password" : "text"}
            inputMode={field.kind === "number" ? "numeric" : undefined}
            value={values[field.name] ?? ""}
            onChange={(e) => update(field.name, e.target.value)}
            placeholder={field.placeholder && `e.g. ${field.placeholder}`}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!!error || undefined}
            required={!field.optional}
            autoFocus={field.name === startAt}
          />
        )}
        {(field.description || field.link) && (
          <FieldDescription>
            {field.description}
            {field.link && (
              <>
                {" "}
                <a
                  href={field.link.href}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex items-center gap-0.5 font-medium text-foreground underline-offset-2 hover:underline"
                >
                  {field.link.label}
                  <ExternalLinkIcon className="size-3" aria-hidden />
                </a>
              </>
            )}
          </FieldDescription>
        )}
        <FieldError>{error}</FieldError>
      </Field>
    );
  };

  // Half-width fields sit side by side, in pairs.
  const rows: FieldSpec[][] = [];
  for (const field of fields) {
    const last = rows.at(-1);
    if (field.half && last?.length === 1 && last[0].half) last.push(field);
    else rows.push([field]);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        onOpenChange(next);
        if (!next) reset();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} noValidate>
          <DialogHeader>
            <DialogTitle>{props.mode === "replace" ? spec.replaceTitle : spec.title}</DialogTitle>
            <DialogDescription>
              {props.mode === "replace" ? `For ${props.connection.name}. Everything else stays the same.` : spec.description}
            </DialogDescription>
          </DialogHeader>

          <FieldGroup className="my-6 gap-5">
            {prefill?.settings && <PrefillNote />}
            {choosing && <ExistingSignIns connections={existing} disabled={pending} onSignIn={signInTo} />}
            {!replacing && spec.paste && (
              <Field>
                <FieldLabel htmlFor={id("paste")}>{spec.paste.label}</FieldLabel>
                <Input
                  id={id("paste")}
                  value={pasted}
                  onChange={(e) => applyPaste(e.target.value)}
                  placeholder={spec.paste.placeholder}
                  autoComplete="off"
                  spellCheck={false}
                />
                <FieldDescription>{pasteNote ?? "Paste one to fill in the fields. It isn't saved."}</FieldDescription>
              </Field>
            )}

            {rows.map((row) => (
              <Fragment key={row.map((field) => field.name).join()}>
                {row.length === 1 ? (
                  renderField(row[0])
                ) : (
                  <div className="grid grid-cols-2 gap-3">{row.map(renderField)}</div>
                )}
                {spec.oauth && !replacing && row.some((field) => field.name === spec.oauth?.after) && (
                  <AuthChoice
                    labelId={id("auth")}
                    options={authOptions}
                    value={auth}
                    server={spec.oauth.server}
                    onChange={(value) => {
                      setAuth(value);
                      setFieldErrors({});
                      setFormError(null);
                    }}
                  />
                )}
                {spec.oauth && !replacing && signingIn && row.some((field) => field.name === spec.oauth?.after) && (
                  <SharingChoice labelId={id("sharing")} value={sharing} server={spec.oauth.server} onChange={setSharing} />
                )}
              </Fragment>
            ))}

            {!replacing && spec.help && (
              <details className="group rounded-lg border px-3 py-2 text-sm">
                <summary className="cursor-pointer text-muted-foreground select-none group-open:mb-2">{spec.help.summary}</summary>
                <p className="mb-2 text-xs text-muted-foreground">{spec.help.intro}</p>
                {spec.help.code && (
                  <pre className="overflow-x-auto rounded-md bg-neutral-50 p-2.5 text-[0.6875rem] leading-relaxed">{spec.help.code}</pre>
                )}
                {spec.help.steps && (
                  <ol className="list-decimal space-y-1 pl-4 text-xs text-muted-foreground">
                    {spec.help.steps.map((step) => (
                      <li key={step}>{step}</li>
                    ))}
                  </ol>
                )}
              </details>
            )}

            {secretMode === "plaintext" && (
              <p className="flex gap-2 text-xs text-muted-foreground">
                <TriangleAlertIcon className="mt-px size-3.5 shrink-0" aria-hidden />
                Local development: {spec.secretNoun} are stored unencrypted. Use test credentials.
              </p>
            )}
            {storageMissing && (
              <p role="alert" className="flex gap-2 text-sm text-destructive">
                <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                Secret storage isn&apos;t set up on this server, so {spec.secretNoun} can&apos;t be saved yet.
              </p>
            )}
            {formError && (
              <p role="alert" className="text-sm text-destructive">
                {formError}
              </p>
            )}
          </FieldGroup>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending || storageMissing}>
              {pending && <Loader2Icon className="animate-spin" aria-hidden />}
              {signingIn ? (pending ? "Opening sign-in…" : choosing ? "Add another" : "Sign in") : pending ? "Testing…" : replacing ? spec.replaceAction : auth === "none" ? "Connect" : "Test & save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A textarea for a pasted key, with a button that reads the key file instead. The file never leaves the browser but as this text. */
function TextareaWithFile({
  field,
  id,
  value,
  invalid,
  autoFocus,
  onChange,
}: {
  field: FieldSpec;
  id: string;
  value: string;
  invalid: boolean;
  autoFocus: boolean;
  onChange: (value: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-col gap-2">
      <textarea
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={field.placeholder}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={invalid || undefined}
        autoFocus={autoFocus}
        rows={5}
        className="min-h-24 w-full rounded-md border bg-transparent px-3 py-2 font-mono text-xs shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive"
      />
      {field.fileAccept && (
        <>
          <input
            ref={fileRef}
            type="file"
            accept={field.fileAccept}
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file && file.size < 20_000) onChange(await file.text());
            }}
          />
          <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => fileRef.current?.click()}>
            <UploadIcon aria-hidden />
            Upload key file
          </Button>
        </>
      )}
    </div>
  );
}

type PersonalSignIn = { id: string; name: string; signedIn: boolean };

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** `name`, or if it's taken, the first of "name 2", "name 3"… that isn't. */
function freeName(name: string, taken: string[]): string {
  const base = name.trim();
  if (!base || !taken.some((other) => sameName(other, base))) return name;
  for (let n = 2; ; n++) if (!taken.some((other) => sameName(other, `${base} ${n}`))) return `${base} ${n}`;
}

/** The workspace's personal connections of this source: sign in to one of them, or add another below. */
function ExistingSignIns({ connections, disabled, onSignIn }: { connections: PersonalSignIn[]; disabled: boolean; onSignIn: (id: string) => void }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-sm font-medium">Already in this workspace</p>
      <p className="text-xs text-muted-foreground">Sign in to one of these, or add another under a name of its own.</p>
      <ul className="mt-1 divide-y">
        {connections.map((connection) => (
          <li key={connection.id} className="flex items-center justify-between gap-3 py-2">
            <span className="min-w-0">
              <span className="block truncate text-sm">{connection.name}</span>
              {connection.signedIn && (
                <span className="block text-xs text-muted-foreground">You&apos;re signed in. Signing in again replaces your login.</span>
              )}
            </span>
            <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => onSignIn(connection.id)}>
              {connection.signedIn ? "Sign in again" : "Sign in"}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const AUTH_CHOICES: Record<ConnectWith, { title: string; who: string }> = {
  oauth: { title: "Sign in", who: "With your account" },
  key: { title: "API key", who: "Shared with workspace" },
  none: { title: "No key needed", who: "For a public server" },
};

/**
 * For a sign-in, how the workspace uses it, fixed once added: each person
 * signs in with their own account, or it's shared and everyone queries as
 * whoever signs in now.
 */
function SharingChoice({
  labelId,
  value,
  server,
  onChange,
}: {
  labelId: string;
  value: "personal" | "org";
  server: string;
  onChange: (value: "personal" | "org") => void;
}) {
  return (
    <Field>
      <FieldLabel id={labelId}>Who signs in</FieldLabel>
      <ToggleGroup
        type="single"
        variant="outline"
        aria-labelledby={labelId}
        value={value}
        onValueChange={(next) => {
          if (next === "personal" || next === "org") onChange(next);
        }}
        className="w-full"
      >
        <ToggleGroupItem value="personal" className="h-auto flex-1 flex-col gap-0 py-2">
          <span className="text-sm font-medium">Requires sign-in</span>
          <span className="text-xs font-normal text-muted-foreground">Everyone signs in themselves</span>
        </ToggleGroupItem>
        <ToggleGroupItem value="org" className="h-auto flex-1 flex-col gap-0 py-2">
          <span className="text-sm font-medium">Shared with workspace</span>
          <span className="text-xs font-normal text-muted-foreground">Everyone queries as you</span>
        </ToggleGroupItem>
      </ToggleGroup>
      <FieldDescription>
        {value === "personal"
          ? `Each person sees what their own account on ${server} can see. Guests can't see its data.`
          : `Everyone in the workspace, and guests of its apps, query ${server} as you, with whatever your account allows.`}{" "}
        This can&apos;t be changed later.
      </FieldDescription>
    </Field>
  );
}

/** How to connect: signing in with an account on the server, a key shared with the workspace, or neither. */
function AuthChoice({
  labelId,
  options,
  value,
  server,
  onChange,
}: {
  labelId: string;
  options: readonly ConnectWith[];
  value: ConnectWith;
  server: string;
  onChange: (value: ConnectWith) => void;
}) {
  const note =
    value === "oauth"
      ? `You sign in on ${server}'s own page.`
      : value === "none"
        ? "Anyone can use this server, so there's nothing to enter."
        : "Sent with every request. Anyone you share a dashboard with sees what this key can see.";
  return (
    <Field>
      {options.length > 1 && <FieldLabel id={labelId}>Connect with</FieldLabel>}
      {options.length > 1 && (
        <ToggleGroup
          type="single"
          variant="outline"
          aria-labelledby={labelId}
          value={value}
          onValueChange={(next) => {
            if (next) onChange(next as ConnectWith);
          }}
          className="w-full items-stretch"
        >
          {options.map((option) => (
            <ToggleGroupItem key={option} value={option} className="h-auto flex-1 flex-col gap-0 py-2 whitespace-normal">
              <span className="text-sm font-medium">{AUTH_CHOICES[option].title}</span>
              <span className="text-xs font-normal text-muted-foreground">{AUTH_CHOICES[option].who}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      )}
      <FieldDescription>{note}</FieldDescription>
    </Field>
  );
}
