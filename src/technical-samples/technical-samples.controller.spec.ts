import { TechnicalSamplesController } from './technical-samples.controller';

describe('TechnicalSamplesController', () => {
  it('filters the technical samples by gas volume', () => {
    const controller = new TechnicalSamplesController();

    const result = controller.getAll('45');

    expect(result.samples).toHaveLength(1);
    expect(result.samples[0]).toMatchObject({ title: 'Известняк', gas_volume: 45 });
  });
});
