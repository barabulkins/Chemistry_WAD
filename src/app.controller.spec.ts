import type { Response } from 'express';
import { AppController } from './app.controller';
import { AppService } from './app.service';

describe('AppController', () => {
  it('redirects the root URL to the technical samples page', () => {
    const controller = new AppController(new AppService());
    const redirect = jest.fn();
    const response = { redirect } as unknown as Response;

    controller.getHello(response);

    expect(redirect).toHaveBeenCalledWith('/technical-samples');
  });
});
