import { ServiceUnavailableException } from '@nestjs/common';
import { AppController } from './app.controller';

describe('AppController', () => {
  const prisma: any = { $queryRaw: jest.fn() };
  const controller = new AppController(prisma);

  it('describes the API at the root', () => {
    expect(controller.root()).toMatchObject({ name: 'PaySplit API', docs: '/docs' });
  });

  it('reports liveness without touching the database', () => {
    expect(controller.health()).toEqual({ status: 'ok' });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('reports readiness from the database', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ '?column?': 1 }]);
    await expect(controller.ready()).resolves.toEqual({ status: 'ok', database: 'up' });
    prisma.$queryRaw.mockRejectedValueOnce(new Error('down'));
    await expect(controller.ready()).rejects.toThrow(ServiceUnavailableException);
  });
});
