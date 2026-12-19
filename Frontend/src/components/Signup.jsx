import { useForm } from "react-hook-form";
import { Link } from "react-router-dom";
import toast from "react-hot-toast";
import api, { apiErrorMessage } from "../api/client";
import { useAuth } from "../context/authContext";

function Signup() {
  const { setAuthUser } = useAuth();
  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm();

  const password = watch("password", "");

  const onSubmit = async (data) => {
    try {
      const response = await api.post("/user/signup", {
        fullname: data.fullname,
        email: data.email,
        password: data.password,
        confirmPassword: data.confirmPassword,
      });
      setAuthUser(response.data?.user);
      toast.success("Signup successful");
    } catch (error) {
      toast.error(apiErrorMessage(error, "Signup failed. Please try again."));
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
          Create a new <span className="text-blue-400">Account</span>
        </h2>

        <div className="space-y-1">
          <label htmlFor="signup-fullname" className="text-sm text-gray-300">
            Full name
          </label>
          <input
            id="signup-fullname"
            type="text"
            autoComplete="name"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 outline-none focus:border-blue-500"
            placeholder="Your full name"
            aria-invalid={errors.fullname ? "true" : "false"}
            {...register("fullname", {
              required: "Full name is required",
              maxLength: { value: 80, message: "Full name is too long" },
              validate: (value) =>
                value.trim().length > 0 || "Full name is required",
            })}
          />
          {errors.fullname && (
            <p role="alert" className="text-sm font-semibold text-red-400">
              {errors.fullname.message}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor="signup-email" className="text-sm text-gray-300">
            Email
          </label>
          <input
            id="signup-email"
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
          <label htmlFor="signup-password" className="text-sm text-gray-300">
            Password
          </label>
          <input
            id="signup-password"
            type="password"
            autoComplete="new-password"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 outline-none focus:border-blue-500"
            placeholder="At least 8 characters"
            aria-invalid={errors.password ? "true" : "false"}
            {...register("password", {
              required: "Password is required",
              minLength: { value: 8, message: "Use at least 8 characters" },
              validate: {
                maxBytes: (value) =>
                  new TextEncoder().encode(value).length <= 72 ||
                  "Password must be at most 72 bytes",
              },
            })}
          />
          {errors.password && (
            <p role="alert" className="text-sm font-semibold text-red-400">
              {errors.password.message}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label
            htmlFor="signup-confirm-password"
            className="text-sm text-gray-300"
          >
            Confirm password
          </label>
          <input
            id="signup-confirm-password"
            type="password"
            autoComplete="new-password"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 outline-none focus:border-blue-500"
            placeholder="Repeat your password"
            aria-invalid={errors.confirmPassword ? "true" : "false"}
            {...register("confirmPassword", {
              required: "Please confirm your password",
              validate: (value) =>
                value === password || "Passwords do not match",
            })}
          />
          {errors.confirmPassword && (
            <p role="alert" className="text-sm font-semibold text-red-400">
              {errors.confirmPassword.message}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full rounded-lg bg-blue-600 py-2 font-semibold text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? "Creating account…" : "Signup"}
        </button>

        <p className="text-sm text-gray-300">
          Already have an account?{" "}
          <Link to="/login" className="text-blue-400 underline">
            Login
          </Link>
        </p>
      </form>
    </main>
  );
}

export default Signup;
