<?php

declare(strict_types=1);

namespace App\Tests\Http;

use PHPUnit\Framework\Attributes\DataProvider;
use Symfony\Bundle\FrameworkBundle\KernelBrowser;
use Symfony\Bundle\FrameworkBundle\Test\WebTestCase;

/**
 * CSRF protection for the cookie session: state-changing API requests must come from the app's origin.
 */
final class RequestOriginCheckTest extends WebTestCase
{
    /**
     * @return iterable<string, array{string, string}>
     */
    public static function stateChangingRequests(): iterable
    {
        yield 'sign in' => ['POST', '/api/login_check'];
        yield 'create subscription' => ['POST', '/api/subs'];
        yield 'replace subscription' => ['PUT', '/api/subs/1'];
        yield 'update profile' => ['PATCH', '/api/profile'];
        yield 'delete account' => ['DELETE', '/api/profile'];
        yield 'registration' => ['POST', '/api/register'];
    }

    #[DataProvider('stateChangingRequests')]
    public function testAnotherOriginIsRefused(string $method, string $path): void
    {
        $client = static::createClient();
        $this->send($client, $method, $path, 'https://attacker.valutir.app');

        self::assertResponseStatusCodeSame(403);
        self::assertResponseHeaderSame('Content-Type', 'application/json');
    }

    #[DataProvider('stateChangingRequests')]
    public function testAMissingOriginIsRefused(string $method, string $path): void
    {
        $client = static::createClient();
        $this->send($client, $method, $path, null);

        self::assertResponseStatusCodeSame(403);
    }

    public function testTheAppsOriginGetsThrough(): void
    {
        $client = static::createClient();
        $this->send($client, 'POST', '/api/subs', (string) $client->getContainer()->getParameter('frontend_url'));

        // Past the check: the firewall now asks for a session.
        self::assertResponseStatusCodeSame(401);
    }

    public function testReadsNeedNoOrigin(): void
    {
        $client = static::createClient();
        $this->send($client, 'GET', '/api/subs', null);

        self::assertResponseStatusCodeSame(401);
    }

    /**
     * @return iterable<string, array{string}>
     */
    public static function signedCallbacks(): iterable
    {
        yield 'Stripe webhook' => ['/api/billing/webhook'];
        yield 'one-click unsubscribe' => ['/api/reminders/unsubscribe'];
    }

    #[DataProvider('signedCallbacks')]
    public function testSignedCallbacksFromOutsideTheAppAreNotRefusedByOrigin(string $path): void
    {
        $client = static::createClient();
        $this->send($client, 'POST', $path, null);

        // Each rejects the missing signature itself; the origin check stays out of the way.
        self::assertNotSame(403, $client->getResponse()->getStatusCode());
    }

    private function send(KernelBrowser $client, string $method, string $path, ?string $origin): void
    {
        $server = ['CONTENT_TYPE' => 'application/json'];
        if (null !== $origin) {
            $server['HTTP_ORIGIN'] = $origin;
        }
        $client->request($method, $path, server: $server, content: '{}');
    }
}
