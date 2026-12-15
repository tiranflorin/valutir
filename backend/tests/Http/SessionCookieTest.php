<?php

declare(strict_types=1);

namespace App\Tests\Http;

use App\Security\SessionCookie;
use App\Tests\Support\AppRequest;
use Lexik\Bundle\JWTAuthenticationBundle\Security\Http\Cookie\JWTCookieProvider;
use Lexik\Bundle\JWTAuthenticationBundle\TokenExtractor\TokenExtractorInterface;
use Symfony\Bundle\FrameworkBundle\Test\WebTestCase;
use Symfony\Component\BrowserKit\Cookie as BrowserCookie;
use Symfony\Component\HttpFoundation\Cookie;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;

/**
 * The sign-in token lives only in an HttpOnly cookie: sign-in sets it, and the API reads it from nowhere else.
 */
final class SessionCookieTest extends WebTestCase
{
    public function testSignInSetsAnHttpOnlyHostOnlyStrictCookieForTheTokenLifetime(): void
    {
        static::bootKernel();
        $provider = static::getContainer()->get('lexik_jwt_authentication.cookie_provider.'.SessionCookie::NAME);
        self::assertInstanceOf(JWTCookieProvider::class, $provider);

        $cookie = $provider->createCookie('header.payload.signature');

        self::assertSame(SessionCookie::NAME, $cookie->getName());
        self::assertTrue($cookie->isHttpOnly());
        self::assertTrue($cookie->isSecure());
        self::assertSame(Cookie::SAMESITE_STRICT, $cookie->getSameSite());
        self::assertSame('/', $cookie->getPath());
        self::assertNull($cookie->getDomain());
        self::assertEqualsWithDelta(time() + 86400, $cookie->getExpiresTime(), 5);
    }

    public function testTheTokenIsReadFromTheCookieOnly(): void
    {
        static::bootKernel();
        $extractor = static::getContainer()->get(TokenExtractorInterface::class);

        self::assertSame('from.the.cookie', $extractor->extract(new Request(cookies: [SessionCookie::NAME => 'from.the.cookie'])));
        self::assertFalse($extractor->extract(new Request(server: ['HTTP_AUTHORIZATION' => 'Bearer from.the.header'])));
    }

    public function testEndingTheSessionExpiresTheCookie(): void
    {
        $cookie = $this->onlyCookie(SessionCookie::end(new JsonResponse(null, 204))->headers->getCookies());

        self::assertTrue($cookie->isCleared());
        self::assertTrue($cookie->isSecure());
        self::assertSame('/', $cookie->getPath());
    }

    public function testARejectedSessionCookieIsExpired(): void
    {
        $client = static::createClient();
        $client->getCookieJar()->set(new BrowserCookie(SessionCookie::NAME, 'not.a.jwt', null, '/', 'localhost', true));
        $client->request('GET', 'https://localhost/api/profile', server: AppRequest::server($client));

        self::assertResponseStatusCodeSame(401);
        self::assertTrue($this->onlyCookie($client->getResponse()->headers->getCookies())->isCleared());
    }

    public function testARequestWithoutTheCookieSetsNoCookie(): void
    {
        $client = static::createClient();
        $client->request('GET', '/api/profile', server: AppRequest::server($client));

        self::assertResponseStatusCodeSame(401);
        self::assertSame([], $client->getResponse()->headers->getCookies());
    }

    /**
     * @param list<Cookie> $cookies
     */
    private function onlyCookie(array $cookies): Cookie
    {
        self::assertCount(1, $cookies);
        self::assertSame(SessionCookie::NAME, $cookies[0]->getName());

        return $cookies[0];
    }
}
