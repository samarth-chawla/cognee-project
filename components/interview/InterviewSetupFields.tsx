"use client";

import { useId, type Ref } from "react";
import { Field, FieldError, FieldHint, Label } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { organizationOptions, organizationSelection } from "@/lib/interview/setup-fields";
import type { OrganizationProfile } from "@/lib/interview/strategy";

export function OrganizationPreference({
  value, onChange, error,
}: {
  value: OrganizationProfile | "";
  onChange: (value: OrganizationProfile | "") => void;
  error?: string;
}) {
  const id = useId();
  return (
    <Field>
      <Label htmlFor={id}>Default organization <span className="text-fg-muted">(optional)</span></Label>
      <Select
        id={id}
        value={value}
        onChange={(event) => onChange(organizationSelection(event.target.value))}
        aria-invalid={Boolean(error) || undefined}
        aria-describedby={error ? `${id}-error` : `${id}-hint`}
        className="md:max-w-[20rem]"
      >
        <option value="">Choose for each interview</option>
        {organizationOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </Select>
      <FieldHint id={`${id}-hint`}>You can change this for each comprehensive interview.</FieldHint>
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </Field>
  );
}

export function ExperienceMonthsField({
  value, onChange, error, inputRef, required, hint,
}: {
  value: string;
  onChange: (value: string) => void;
  error?: string;
  inputRef?: Ref<HTMLInputElement>;
  required?: boolean;
  hint?: string;
}) {
  const id = useId();
  return (
    <Field>
      <Label htmlFor={id}>Professional experience in months</Label>
      <Input
        ref={inputRef}
        id={id}
        name="professionalExperienceMonths"
        inputMode="numeric"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-required={required || undefined}
        aria-invalid={Boolean(error) || undefined}
        aria-describedby={error ? `${id}-error ${id}-hint` : `${id}-hint`}
        className="md:max-w-[20rem]"
      />
      <FieldHint id={`${id}-hint`}>
        {hint ?? "Enter 0 if you have no professional experience. Experience helps set the difficulty."}
      </FieldHint>
      {error && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </Field>
  );
}
