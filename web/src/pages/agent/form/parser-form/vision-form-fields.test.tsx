import { fireEvent, render, screen } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';
import message from '@/components/ui/message';
import { FileType } from '@/constants/file';
import { VisionEnhancementFormFields } from './vision-form-fields';

jest.mock('@/hooks/use-llm-request', () => ({
  useFetchAllAddedModels: () => ({
    data: [
      {
        model_id: 'model-A',
        name: 'gpt-6.2-sol',
        provider_name: 'OpenAI-API-Compatible',
      },
      {
        model_id: 'model-B',
        name: 'other',
        provider_name: 'OpenAI-API-Compatible',
      },
    ],
  }),
  useFetchDefaultModelDictionary: () => ({ img2txt_id: 'model-A' }),
}));

jest.mock('@/components/ui/message', () => ({
  __esModule: true,
  default: { warning: jest.fn() },
}));

jest.mock('../../context', () => ({ useResourceTenantId: () => 'tenant-1' }));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('@/components/ragflow-form', () => ({
  RAGFlowFormItem: ({ name, children }: any) => {
    const {
      Controller,
      useFormContext,
    }: typeof import('react-hook-form') = require('react-hook-form');
    const { control } = useFormContext();
    return (
      <Controller
        name={name}
        control={control}
        render={({ field }) =>
          typeof children === 'function' ? children(field) : children
        }
      />
    );
  },
}));

jest.mock('@/components/model-tree-select', () => ({
  ModelTypeMap: { img2txt_id: ['image2text'] },
  ModelTreeSelectFormField: ({ name }: any) => {
    const {
      Controller,
      useFormContext,
    }: typeof import('react-hook-form') = require('react-hook-form');
    const { control } = useFormContext();
    return (
      <Controller
        name={name}
        control={control}
        render={({ field }) => (
          <select aria-label="Vision model" {...field}>
            <option value="">Default</option>
            <option value="model-A">A</option>
            <option value="model-B">B</option>
          </select>
        )}
      />
    );
  },
}));

jest.mock('@/components/originui/select-with-search', () => ({
  SelectWithSearch: ({ value, onChange, options, placeholder }: any) => (
    <select
      aria-label={placeholder ? 'Description language' : 'Reasoning effort'}
      value={value ?? ''}
      onChange={(event) => onChange?.(event.target.value)}
    >
      <option value="">{placeholder}</option>
      {options.map((option: any) => (
        <option
          disabled={option.disabled}
          key={option.value}
          value={option.value}
        >
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

function ParserVisionForm({ model = '' }: { model?: string }) {
  const form = useForm({
    defaultValues: {
      enable_vision_enhancement: false,
      vlm: { llm_id: model, system_prompt: '' },
    },
  });
  return (
    <FormProvider {...form}>
      <VisionEnhancementFormFields />
    </FormProvider>
  );
}

describe('global vision model selection', () => {
  it('keeps timeout independent of the model and lets users restore the default', () => {
    render(<ParserVisionForm model="model-A" />);
    const toggle = screen.getByRole('switch');
    expect(screen.queryByRole('spinbutton')).toBeNull();
    fireEvent.click(toggle);
    const timeout = screen.getByRole('spinbutton');
    expect(timeout).toHaveValue(null);
    fireEvent.change(timeout, { target: { value: '120' } });
    fireEvent.change(screen.getByLabelText('Reasoning effort'), {
      target: { value: 'high' },
    });
    fireEvent.change(screen.getByLabelText('Vision model'), {
      target: { value: 'model-B' },
    });
    expect(timeout).toHaveValue(120);
    for (const value of ['601', '0', '1.5']) {
      fireEvent.change(timeout, { target: { value } });
      expect(timeout).toHaveAttribute('aria-invalid', 'true');
      fireEvent.blur(timeout);
      expect(timeout).toHaveValue(120);
    }
    fireEvent.change(timeout, { target: { value: '' } });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(screen.getByRole('spinbutton')).toHaveValue(null);
  });

  it('keeps effort when toggling and resets it when the model changes', () => {
    render(<ParserVisionForm model="model-A" />);
    const toggle = screen.getByRole('switch');
    fireEvent.click(toggle);
    const effort = screen.getByLabelText('Reasoning effort');
    expect(effort).toHaveValue('default');
    expect(screen.getByRole('option', { name: 'none' })).toBeDisabled();
    fireEvent.change(effort, { target: { value: 'high' } });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(screen.getByLabelText('Reasoning effort')).toHaveValue('high');
    const model = screen.getByLabelText('Vision model');
    fireEvent.change(model, { target: { value: 'model-B' } });
    expect(screen.queryByLabelText('Reasoning effort')).toBeNull();
    fireEvent.change(model, { target: { value: 'model-A' } });
    expect(screen.getByLabelText('Reasoning effort')).toHaveValue('default');
  });

  it('offers the shared language and prompt only while enhancement is on', () => {
    render(<ParserVisionForm />);
    expect(
      screen.queryByPlaceholderText('flow.systemPromptPlaceholder'),
    ).toBeNull();
    expect(screen.queryByLabelText('Description language')).toBeNull();

    fireEvent.click(screen.getByRole('switch'));

    expect(
      screen.getByPlaceholderText('flow.systemPromptPlaceholder'),
    ).toBeInTheDocument();
    // Empty means follow the knowledge base language; the user can override it
    // when they want captions in a different language.
    expect(screen.getByLabelText('Description language')).toHaveValue('');
  });

  it('stores an explicit description language', () => {
    render(<ParserVisionForm />);
    fireEvent.click(screen.getByRole('switch'));

    const language = screen.getByLabelText('Description language');
    fireEvent.change(language, { target: { value: 'Japanese' } });

    expect(language).toHaveValue('Japanese');
  });

  it('selects default A on first enable and preserves user-selected B across toggles', () => {
    render(<ParserVisionForm />);
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByLabelText('Vision model')).toHaveValue('model-A');

    fireEvent.change(screen.getByLabelText('Vision model'), {
      target: { value: 'model-B' },
    });
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.queryByLabelText('Vision model')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByLabelText('Vision model')).toHaveValue('model-B');
  });

  it('keeps saved model B when enhancement is enabled again', () => {
    render(<ParserVisionForm model="model-B" />);
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByLabelText('Vision model')).toHaveValue('model-B');
  });
});

const visionWarningMock = message.warning as jest.Mock;

function ParserVisionFormWithImage({
  ocrEnabled = false,
}: {
  ocrEnabled?: boolean;
}) {
  const form = useForm({
    defaultValues: {
      enable_vision_enhancement: true,
      vlm: { llm_id: 'model-B', system_prompt: '' },
      setups: [{ fileFormat: FileType.Image, ocr_enabled: ocrEnabled }],
    },
  });
  return (
    <FormProvider {...form}>
      <VisionEnhancementFormFields />
    </FormProvider>
  );
}

describe('vision enhancement switch guard', () => {
  beforeEach(() => {
    visionWarningMock.mockClear();
  });

  it('blocks turning enhancement off while image OCR is off', () => {
    render(<ParserVisionFormWithImage ocrEnabled={false} />);

    fireEvent.click(screen.getByRole('switch'));

    expect(visionWarningMock).toHaveBeenCalledWith(
      'flow.imageTextSourceRequired',
    );
    // Still on: the model and prompt fields stay visible.
    expect(screen.getByLabelText('Vision model')).toBeInTheDocument();
  });

  it('allows turning enhancement off while image OCR is on', () => {
    render(<ParserVisionFormWithImage ocrEnabled={true} />);

    fireEvent.click(screen.getByRole('switch'));

    expect(visionWarningMock).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Vision model')).not.toBeInTheDocument();
  });
});
