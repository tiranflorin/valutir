<?php

declare(strict_types=1);

namespace App\Security;

use App\Entity\User;
use Lexik\Bundle\JWTAuthenticationBundle\Security\Http\Authentication\AuthenticationSuccessHandler;
use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\EventDispatcher\Attribute\AsEventListener;
use Symfony\Component\HttpFoundation\Cookie;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\ResponseEvent;

/**
 * The signed-in session: a JWT kept in an HttpOnly cookie that page scripts can't read.
 * Sign-in (json_login) sets it through Lexik's success handler, configured in lexik_jwt_authentication.yaml.
 * Controllers call start() to issue a fresh one and end() when the session is over; every 401 for a
 * request that carried the cookie also expires it, so the browser stops sending a dead token.
 */
final class SessionCookie
{
    public const string NAME = '__Host-valutir_session';

    public function __construct(
        #[Autowire(service: 'lexik_jwt_authentication.handler.authentication_success')]
        private readonly AuthenticationSuccessHandler $successHandler,
    ) {
    }

    /**
     * A JSON response with `$data` that also signs this browser in as `$user` with a new token.
     *
     * @param array<string, mixed> $data
     */
    public function start(User $user, array $data): Response
    {
        return $this->successHandler->handleAuthenticationSuccess($user, null, $data);
    }

    /**
     * @template T of Response
     *
     * @param T $response
     *
     * @return T
     */
    public static function end(Response $response): Response
    {
        $response->headers->clearCookie(self::NAME, '/', null, true, true, Cookie::SAMESITE_STRICT);

        return $response;
    }

    #[AsEventListener]
    public function expireRejectedSession(ResponseEvent $event): void
    {
        if (Response::HTTP_UNAUTHORIZED === $event->getResponse()->getStatusCode()
            && $event->getRequest()->cookies->has(self::NAME)) {
            self::end($event->getResponse());
        }
    }
}
