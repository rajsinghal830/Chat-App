import { useForm } from "react-hook-form";
import { Link } from "react-router-dom";
import toast from "react-hot-toast";
import api, { apiErrorMessage } from "../api/client";
import { useAuth } from "../context/authContext";

function Login() {
  const { setAuthUser } = useAuth();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm();

  const onSubmit = async (data) => {
    try {
      const response = await api.post("/user/login", {
        email: data.email,
        password: data.password,
      });
      setAuthUser(response.data?.user);
      toast.success("Login successful");
    } catch (error) {
      toast.error(apiErrorMessage(error, "Login failed. Please try again."));
    }
  };

  return (
    <main className="min-h-[100dvh] bg-slate-950 text-gray-100 flex items-center justify-center px-4">
      <form
        noValidate
        onSubmit={handleSubmit(onSubmit)}
        className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900 px-6 py-6 space-y-4 shadow-xl"
      >
        <h1 className="text-2xl font-bold text-blue-500">Messenger</h1>
        <h2 className="text-xl font-semibold">
          Login with your <span className="text-blue-400">Account</span>
        </h2>

        <div className="space-y-1">
          <label htmlFor="login-email" className="text-sm text-gray-300">
            Email
          </label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 outline-none focus:border-blue-500"
            placeholder="you@example.com"
            aria-invalid={errors.email ? "true" : "false"}
            {...register("email", {
              required: "Email is required",
              maxLength: { value: 254, message: "Email is too long" },
            })}
          />
          {errors.email && (
            <p role="alert" className="text-sm font-semibold text-red-400">
              {errors.email.message}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor="login-password" className="text-sm text-gray-300">
            Password
          </label>
          <input
            id="login-password"
            type="password"
            autoComplete="current-password"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 outline-none focus:border-blue-500"
            placeholder="Your password"
            aria-invalid={errors.password ? "true" : "false"}
            {...register("password", {
              required: "Password is required",
            })}
          />
          {errors.password && (
            <p role="alert" className="text-sm font-semibold text-red-400">
              {errors.password.message}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full rounded-lg bg-blue-600 py-2 font-semibold text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? "Logging in…" : "Login"}
        </button>

        <p className="text-sm text-gray-300">
          Don&apos;t have an account?{" "}
          <Link to="/signup" className="text-blue-400 underline">
            Signup
          </Link>
        </p>
      </form>
    </main>
  );
}

export default Login;
