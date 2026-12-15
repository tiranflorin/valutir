<?php

declare(strict_types=1);

namespace App\Security;

use Psr\Log\LoggerInterface;
use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\EventDispatcher\Attribute\AsEventListener;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\KernelEvents;

/**
 * CSRF protection for the cookie session: a state-changing API request must come from the app itself.
 * SameSite=Strict alone isn't enough, because the browser counts sibling subdomains of the app as the
 * same site. Browsers always send Origin on POST, PUT, PATCH and DELETE, so a missing one is refused too.
 * Runs before the firewall (priority 8), so sign-in is covered as well.
 */
final class RequestOriginCheck
{
    /** Callers that aren't the app, authorized by their own signature instead of the cookie. */
    private const array EXEMPT_PATHS = [
        '/api/billing/webhook', // Stripe, checked by StripeWebhookVerifier
        '/api/reminders/unsubscribe', // RFC 8058 one-click posts from mail clients, signed token
    ];

    public function __construct(
        #[Autowire('%frontend_url%')] private readonly string $frontendUrl,
        private readonly LoggerInterface $logger,
    ) {
    }

    #[AsEventListener(event: KernelEvents::REQUEST, priority: 16)]
    public function rejectForeignOrigin(RequestEvent $event): void
    {
        $request = $event->getRequest();
        $path = $request->getPathInfo();
        if (!$event->isMainRequest()
            || $request->isMethodSafe()
            || !str_starts_with($path, '/api/')
            || \in_array($path, self::EXEMPT_PATHS, true)
            || $request->headers->get('Origin') === $this->frontendUrl) {
            return;
        }

        $this->logger->notice('Refused an API request from another origin.', ['method' => $request->getMethod(), 'path' => $path]);
        $event->setResponse(new JsonResponse(
            ['message' => 'This request must come from the ValuTir app.'],
            Response::HTTP_FORBIDDEN,
        ));
    }
}
