FROM composer:2 AS vendor

WORKDIR /app
COPY composer.json composer.lock ./
# The optimized autoloader scans the classmap directories declared in
# composer.json. Copying only the manifests left `database/seeds` absent and
# made every image build fail before Laravel was even unpacked into the final
# stage; copy the two source trees the autoloader needs here.
COPY app ./app
COPY database ./database
RUN composer install \
      --no-interaction \
      --no-scripts \
      --no-dev \
      --prefer-dist \
      --optimize-autoloader

# composer.lock pins Symfony 8.x packages that require PHP >= 8.4.1.
FROM php:8.4-apache

RUN apt-get update && apt-get install -y --no-install-recommends \
      git \
      unzip \
      wget \
      default-mysql-client \
      libfreetype6-dev \
      libicu-dev \
      libjpeg62-turbo-dev \
      libonig-dev \
      libpng-dev \
      libxml2-dev \
      libzip-dev \
    && docker-php-ext-configure gd --with-freetype --with-jpeg \
    && docker-php-ext-install -j"$(nproc)" \
      bcmath gd intl mbstring pdo_mysql xml zip \
    && a2enmod rewrite \
    && rm -rf /var/lib/apt/lists/*

# Serve Laravel's public/ directory as the Apache document root.
ENV APACHE_DOCUMENT_ROOT=/var/www/html/public
RUN sed -ri -e 's!/var/www/html!${APACHE_DOCUMENT_ROOT}!g' \
      /etc/apache2/sites-available/*.conf \
    && sed -ri -e 's!/var/www/!${APACHE_DOCUMENT_ROOT}!g' \
      /etc/apache2/apache2.conf /etc/apache2/conf-available/*.conf

WORKDIR /var/www/html
COPY --from=vendor /app/vendor ./vendor
COPY . .

RUN mkdir -p storage/framework/{cache,sessions,testing,views} storage/logs bootstrap/cache \
    && chown -R www-data:www-data storage bootstrap/cache \
    && php artisan package:discover --ansi || true

COPY docker-entrypoint.sh /usr/local/bin/win2x-entrypoint
RUN chmod +x /usr/local/bin/win2x-entrypoint

EXPOSE 80
ENTRYPOINT ["win2x-entrypoint"]
