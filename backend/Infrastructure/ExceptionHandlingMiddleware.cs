using System.Text.Json;
using Karaoke.Api.Infrastructure;

namespace Karaoke.Api.Infrastructure;

public sealed class ExceptionHandlingMiddleware(
    RequestDelegate next,
    ILogger<ExceptionHandlingMiddleware> logger)
{
    public async Task InvokeAsync(HttpContext context)
    {
        try
        {
            await next(context);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        {
            logger.LogDebug("Request {Path} was cancelled by the client", context.Request.Path);
        }
        catch (Exception exception)
        {
            var status = exception is ApiException apiException ? apiException.StatusCode : StatusCodes.Status500InternalServerError;
            var code = exception is ApiException known ? known.Code : "internal_error";
            var message = exception is ApiException safe ? safe.Message : "An unexpected server error occurred.";

            if (status >= 500)
                logger.LogError(exception, "Request {Path} failed", context.Request.Path);
            else
                logger.LogInformation(exception, "Request {Path} was rejected", context.Request.Path);

            if (context.Response.HasStarted)
                throw;

            context.Response.Clear();
            context.Response.StatusCode = status;
            context.Response.ContentType = "application/json";
            await JsonSerializer.SerializeAsync(
                context.Response.Body,
                new { error = new { code, message } },
                cancellationToken: context.RequestAborted);
        }
    }
}
