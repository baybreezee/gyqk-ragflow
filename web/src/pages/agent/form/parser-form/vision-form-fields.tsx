import { useCrossLanguageOptions } from '@/components/cross-language-form-field';
import {
  ModelTreeSelectFormField,
  ModelTypeMap,
} from '@/components/model-tree-select';
import { SelectWithSearch } from '@/components/originui/select-with-search';
import { RAGFlowFormItem } from '@/components/ragflow-form';
import { Input } from '@/components/ui/input';
import message from '@/components/ui/message';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { FileType } from '@/constants/file';
import { LLMFactory, ModelTypeToField } from '@/constants/llm';
import {
  useFetchAllAddedModels,
  useFetchDefaultModelDictionary,
} from '@/hooks/use-llm-request';
import { getRealModelName, parseModelValue } from '@/utils/llm-util';
import { type ChangeEvent, useCallback, useEffect, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useResourceTenantId } from '../../context';
import { ParserFormSchemaType } from './schema';

type VisionEnhancementSwitchProps = {
  enabled: boolean | undefined;
  onEnabledChange: (value: boolean) => void;
};

// Turning the enhancement on prefills an empty model with the tenant's
// image2text default.
function VisionEnhancementSwitch({
  enabled,
  onEnabledChange,
}: VisionEnhancementSwitchProps) {
  const { t } = useTranslation();
  const form = useFormContext<ParserFormSchemaType>();
  const defaultModelDictionary = useFetchDefaultModelDictionary();

  const handleCheckedChange = useCallback(
    (checked: boolean) => {
      // Turning the enhancement off while an image setup runs without OCR
      // leaves the image with no text source, so keep it on and say why.
      if (!checked) {
        const setups = form.getValues('setups') ?? [];
        const imageOcrOff = setups.some(
          (setup) =>
            setup?.fileFormat === FileType.Image &&
            setup?.ocr_enabled === false,
        );
        if (imageOcrOff) {
          message.warning(t('flow.imageTextSourceRequired'));
          return;
        }
      }
      onEnabledChange(checked);
      if (checked && !form.getValues('vlm.llm_id')) {
        const modelId = defaultModelDictionary[ModelTypeToField.vlm];
        if (modelId) {
          form.setValue('vlm.llm_id', modelId, { shouldDirty: true });
        }
      }
    },
    [onEnabledChange, form, defaultModelDictionary, t],
  );

  return <Switch checked={!!enabled} onCheckedChange={handleCheckedChange} />;
}

const requiresReasoning = new Set([
  'gpt-6.2-sol',
  'gpt-6.1-sol',
  'gpt-6-astra',
  'gpt-6.2-astra',
  'gpt-6.3-astra',
]);
const optionalReasoning = new Set(['gpt-6-sol', 'gpt-6-terra', 'gpt-6-luna']);

function VisionEffortField() {
  const { t } = useTranslation();
  const { watch, setValue, getValues, control } =
    useFormContext<ParserFormSchemaType>();
  const modelId = useWatch({ control, name: 'vlm.llm_id' }) ?? '';
  const tenantId = useResourceTenantId();
  const { data: models } = useFetchAllAddedModels(undefined, tenantId);
  const selected = models.find((model) => model.model_id === modelId);
  const legacy = parseModelValue(modelId);
  const provider = selected?.provider_name ?? legacy?.model_provider;
  const model = getRealModelName(
    selected?.name ?? legacy?.model_name ?? modelId,
  ).toLowerCase();
  const required = requiresReasoning.has(model);

  useEffect(() => {
    let previous = getValues('vlm.llm_id');
    const subscription = watch((values, { name }) => {
      const next = values.vlm?.llm_id;
      const changed = next !== previous;
      previous = next;
      if (name === 'vlm.llm_id' && changed && values.vlm?.effort) {
        setValue('vlm.effort', 'default', { shouldDirty: true });
      }
    });
    return () => subscription.unsubscribe();
  }, [getValues, setValue, watch]);

  if (
    (provider && provider !== LLMFactory.OpenAiAPICompatible) ||
    (!required && !optionalReasoning.has(model))
  )
    return null;

  const options = [
    {
      value: 'default',
      label: t(
        required ? 'flow.visionEffortLowDefault' : 'flow.visionEffortDefault',
      ),
    },
    { value: 'none', label: 'none', disabled: required },
    ...['low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({
      value,
      label: value,
    })),
  ];
  return (
    <RAGFlowFormItem
      name="vlm.effort"
      label={t('flow.visionEffort')}
      tooltip={t('flow.visionEffortTip')}
    >
      {(field) => (
        <SelectWithSearch
          options={options}
          value={field.value || 'default'}
          onChange={field.onChange}
        />
      )}
    </RAGFlowFormItem>
  );
}

function VisionTimeoutField() {
  const { t } = useTranslation();
  const { setValue } = useFormContext<ParserFormSchemaType>();
  // The canvas syncs form changes immediately. Keep invalid edits local.
  const [invalidDraft, setInvalidDraft] = useState<number>();
  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    const seconds = raw === '' ? null : Number(raw);
    if (
      seconds !== null &&
      (!Number.isInteger(seconds) || seconds < 1 || seconds > 600)
    ) {
      setInvalidDraft(seconds);
      return;
    }
    setInvalidDraft(undefined);
    setValue('vlm.timeout', seconds, {
      shouldDirty: true,
      shouldValidate: true,
    });
  };
  const handleBlur = () => setInvalidDraft(undefined);

  return (
    <RAGFlowFormItem
      name="vlm.timeout"
      label={t('flow.visionTimeout')}
      tooltip={t('flow.visionTimeoutTip')}
      description={
        invalidDraft !== undefined && (
          <span role="alert" className="text-destructive">
            {t('flow.visionTimeoutRange')}
          </span>
        )
      }
    >
      {(field) => (
        <Input
          ref={field.ref}
          name={field.name}
          type="number"
          min={1}
          max={600}
          step={1}
          placeholder={t('flow.visionTimeoutDefault')}
          value={invalidDraft ?? field.value ?? ''}
          onChange={handleChange}
          onBlur={handleBlur}
          aria-invalid={invalidDraft !== undefined}
        />
      )}
    </RAGFlowFormItem>
  );
}

// Global vision enhancement fields live at the form's top level
// (`enable_vision_enhancement` and `vlm`)
// alongside `setups`, matching the backend Parser component's params contract.
// The description language is optional: leaving it empty follows the knowledge
// base language, which still drives tokenization and retrieval.
export function VisionEnhancementFormFields() {
  const { t } = useTranslation();
  const resourceTenantId = useResourceTenantId();
  const crossLanguageOptions = useCrossLanguageOptions();
  const enabled = useWatch({ name: 'enable_vision_enhancement' });

  return (
    <>
      <RAGFlowFormItem
        name="enable_vision_enhancement"
        label={t('flow.enableVisionEnhancement')}
        tooltip={t('flow.enableVisionEnhancementTip')}
        horizontal={true}
        labelClassName="w-full"
        valueClassName="w-8"
      >
        {(field) => (
          <VisionEnhancementSwitch
            enabled={field.value}
            onEnabledChange={field.onChange}
          />
        )}
      </RAGFlowFormItem>
      {enabled && (
        <ModelTreeSelectFormField
          name="vlm.llm_id"
          label={t('chat.model')}
          modelTypes={ModelTypeMap.img2txt_id}
          allowClear
          resourceTenantId={resourceTenantId}
        />
      )}
      {enabled && <VisionEffortField />}
      {enabled && <VisionTimeoutField />}
      {enabled && (
        <RAGFlowFormItem
          name="vlm.lang"
          label={t('flow.descriptionLanguage')}
          tooltip={t('flow.descriptionLanguageTip')}
        >
          {(field) => (
            <SelectWithSearch
              options={crossLanguageOptions}
              value={field.value}
              onChange={field.onChange}
              allowClear
              placeholder={t('flow.followKnowledgeBaseLanguage')}
            />
          )}
        </RAGFlowFormItem>
      )}
      {enabled && (
        <RAGFlowFormItem
          name="vlm.system_prompt"
          label={t('flow.systemPrompt')}
          tooltip={t('flow.visionEnhancementPromptTip')}
        >
          <Textarea placeholder={t('flow.systemPromptPlaceholder')} />
        </RAGFlowFormItem>
      )}
    </>
  );
}
